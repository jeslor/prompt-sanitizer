# frozen_string_literal: true

require "tmpdir"

RSpec.describe PromptSanitizer::Engines::ModelFiles do
  rev = "7ffa9a043d54d1be65afb281eddf0ffbe629385b"
  env_keys = %w[HF_HUB_CACHE HF_HOME HF_HUB_OFFLINE]

  around do |example|
    saved = env_keys.to_h { |k| [k, ENV.fetch(k, nil)] }
    env_keys.each { |k| ENV.delete(k) }
    Dir.mktmpdir do |dir|
      @dir = dir
      example.run
    end
  ensure
    saved.each { |k, v| v.nil? ? ENV.delete(k) : ENV[k] = v }
  end

  let(:files) { described_class.new("openai/privacy-filter", revision: rev, cache_dir: @dir) }

  it "uses the Hugging Face cache layout" do
    expect(files.snapshot_dir).to eq(File.join(@dir, "models--openai--privacy-filter", "snapshots", rev))
  end

  it "finds the cache from HF_HUB_CACHE, then HF_HOME" do
    ENV["HF_HOME"] = File.join(@dir, "home")
    plain = described_class.new("a/b", revision: rev)
    expect(plain.snapshot_dir).to start_with(File.join(@dir, "home", "hub", "models--a--b"))
    ENV["HF_HUB_CACHE"] = File.join(@dir, "hub2")
    expect(plain.snapshot_dir).to start_with(File.join(@dir, "hub2", "models--a--b"))
  end

  it "requires a full commit hash" do
    expect { described_class.new("a/b", revision: "main") }.to raise_error(PromptSanitizer::ConfigurationError)
  end

  it "returns a cached file without downloading" do
    path = File.join(files.snapshot_dir, "onnx", "model_q4.onnx")
    FileUtils.mkdir_p(File.dirname(path))
    File.write(path, "x")
    expect(files).not_to receive(:download)
    expect(files.fetch("onnx/model_q4.onnx")).to eq(path)
  end

  it "downloads a missing file through a temporary file" do
    allow(files).to receive(:get) do |uri, tmp|
      expect(uri.to_s).to eq("https://huggingface.co/openai/privacy-filter/resolve/#{rev}/tokenizer.json")
      File.write(tmp, "{}")
    end
    path = nil
    expect { path = files.fetch("tokenizer.json") }.to output(/downloading/).to_stderr
    expect(File.read(path)).to eq("{}")
    expect(Dir.children(files.snapshot_dir)).to eq(["tokenizer.json"])
  end

  it "cleans up and raises DownloadError when the download fails" do
    allow(files).to receive(:get) do |_uri, tmp|
      File.write(tmp, "partial")
      raise SocketError, "no network"
    end
    expect { files.fetch("tokenizer.json") }
      .to raise_error(described_class::DownloadError, /no network/)
      .and output.to_stderr
    expect(Dir.children(files.snapshot_dir)).to be_empty
  end

  it "does not download when HF_HUB_OFFLINE is set" do
    ENV["HF_HUB_OFFLINE"] = "1"
    expect(files).not_to receive(:get)
    expect { files.fetch("tokenizer.json") }.to raise_error(described_class::DownloadError, /HF_HUB_OFFLINE/)
  end
end
