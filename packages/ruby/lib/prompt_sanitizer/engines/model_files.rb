# frozen_string_literal: true

require "fileutils"
require "net/http"
require "uri"

module PromptSanitizer
  module Engines
    # Finds or downloads model files from the Hugging Face Hub.
    #
    # Files are stored in the standard Hugging Face cache layout
    # (<cache>/models--<org>--<name>/snapshots/<revision>/<file>), so a model
    # downloaded by the Python package (huggingface_hub) is reused here, and
    # the other way round.
    #
    # The cache directory is, in order: the +cache_dir+ argument,
    # $HF_HUB_CACHE, $HF_HOME/hub, ~/.cache/huggingface/hub.
    # Set HF_HUB_OFFLINE=1 to fail instead of downloading. HF_TOKEN is sent
    # to huggingface.co only (not to the CDN it redirects to).
    class ModelFiles
      HUB_URL       = "https://huggingface.co"
      MAX_REDIRECTS = 5
      COMMIT_HASH   = /\A\h{40}\z/

      # Raised when a file cannot be found or downloaded.
      class DownloadError < PromptSanitizer::Error; end

      # @param repo      [String] e.g. "openai/privacy-filter"
      # @param revision  [String] a full 40-character commit hash
      # @param cache_dir [String, nil]
      def initialize(repo, revision:, cache_dir: nil)
        unless COMMIT_HASH.match?(revision.to_s)
          raise ConfigurationError,
                "revision must be a full commit hash (got #{revision.inspect}); " \
                "use model_dir: to load a local copy of another version"
        end

        @repo      = repo
        @revision  = revision
        @cache_dir = cache_dir
      end

      # Directory this revision's files are stored in.
      def snapshot_dir
        File.join(cache_root, "models--#{@repo.gsub("/", "--")}", "snapshots", @revision)
      end

      # Local path of +name+, downloading it first if needed.
      def fetch(name)
        path = File.join(snapshot_dir, name)
        return path if File.file?(path)

        if %w[1 true yes on].include?(ENV["HF_HUB_OFFLINE"].to_s.downcase)
          raise DownloadError, "#{@repo}/#{name} is not in #{snapshot_dir} and HF_HUB_OFFLINE is set"
        end

        download("#{HUB_URL}/#{@repo}/resolve/#{@revision}/#{name}", path)
        path
      end

      private

      def cache_root
        return File.expand_path(@cache_dir.to_s) if @cache_dir
        return File.expand_path(ENV["HF_HUB_CACHE"]) if ENV["HF_HUB_CACHE"]
        return File.join(File.expand_path(ENV["HF_HOME"]), "hub") if ENV["HF_HOME"]

        File.expand_path("~/.cache/huggingface/hub")
      end

      # Streams +url+ to +dest+ through a temporary file, following redirects.
      def download(url, dest)
        FileUtils.mkdir_p(File.dirname(dest))
        tmp = "#{dest}.#{Process.pid}.#{Thread.current.object_id}.incomplete"
        warn "[PromptSanitizer] downloading #{url.sub(%r{/resolve/\h+/}, "/")} …"
        get(URI(url), tmp)
        File.rename(tmp, dest)
      rescue SocketError, SystemCallError, IOError, Net::ProtocolError, Timeout::Error => e
        raise DownloadError, "could not download #{url}: #{e.message}"
      ensure
        FileUtils.rm_f(tmp) if tmp
      end

      def get(uri, tmp, redirects = 0) # rubocop:disable Metrics/AbcSize,Metrics/MethodLength
        Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https", read_timeout: 120) do |http|
          request = Net::HTTP::Get.new(uri)
          request["User-Agent"] = "prompt-sanitizer-ruby/#{PromptSanitizer::VERSION}"
          request["Accept-Encoding"] = "identity" # keep Content-Length comparable
          token = ENV["HF_TOKEN"]
          request["Authorization"] = "Bearer #{token}" if token && uri.host == URI(HUB_URL).host
          http.request(request) do |response|
            case response
            when Net::HTTPRedirection
              raise DownloadError, "too many redirects for #{uri}" if redirects >= MAX_REDIRECTS

              return get(URI.join(uri.to_s, response["location"]), tmp, redirects + 1)
            when Net::HTTPSuccess
              written = File.open(tmp, "wb") do |f|
                response.read_body { |chunk| f.write(chunk) }
                f.size
              end
              expected = response["content-length"]&.to_i
              raise DownloadError, "incomplete download of #{uri}" if expected && written != expected
            else
              raise DownloadError, "HTTP #{response.code} for #{uri}"
            end
          end
        end
      end
    end
  end
end
