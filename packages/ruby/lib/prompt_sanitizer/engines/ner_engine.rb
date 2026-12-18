# frozen_string_literal: true

module PromptSanitizer
  module Engines
    # NER Engine — Layer 2 of prompt-sanitizer (SMART / FULL mode only).
    #
    # Runs the OpenAI Privacy Filter model (openai/privacy-filter, Apache-2.0)
    # on CPU with ONNX Runtime, and finds people, addresses, emails, phone
    # numbers, URLs, private dates, account numbers and secrets in context.
    # It gives the same spans and confidences as the Python and JavaScript
    # packages.
    #
    # Requires two optional gems:
    #
    #   gem "onnxruntime", ">= 0.11"
    #   gem "tokenizers",  ">= 0.7"
    #
    # Without them, #detect warns once and returns [] (FAST-mode results).
    #
    # The model files (q4 weights by default, about 0.9 GB) are downloaded on
    # first use, at a pinned revision, into the Hugging Face cache (see
    # ModelFiles). Pass +model_dir:+ to load a local copy instead, for
    # example on a machine without network access. Download failures raise
    # ModelFiles::DownloadError rather than silently skipping detection.
    #
    # The model is loaded lazily on the first #detect call (or by #load!) and
    # then shared: #detect is safe to call from several threads.
    class NEREngine
      PF = PrivacyFilter

      # @param dtype     [Symbol]  :q4 (default, ~0.9 GB), :q4f16, :quantized
      #                            (int8), :fp16 or :fp32
      # @param model_dir [String, nil] a local directory laid out like the
      #                  model repository (tokenizer.json and onnx/…); skips
      #                  the download
      # @param revision  [String]  Hub commit to download; defaults to the
      #                  revision this release was tested with
      # @param cache_dir [String, nil] Hugging Face cache directory override
      # @param threads   [Integer, nil] ONNX Runtime intra-op threads
      # @param backend   [Symbol, nil] deprecated and ignored (was :informers / :mitie)
      # @param model     [String, nil] deprecated and ignored
      # rubocop:disable Metrics/ParameterLists
      def initialize(dtype: PF::DEFAULT_DTYPE, model_dir: nil, revision: PF::MODEL_REVISION,
                     cache_dir: nil, threads: nil, backend: nil, model: nil)
        # rubocop:enable Metrics/ParameterLists
        @dtype = dtype.to_sym
        unless PF::DTYPE_FILES.key?(@dtype)
          raise ConfigurationError,
                "Unknown NER dtype: #{dtype.inspect}. Use one of #{PF::DTYPE_FILES.keys.map(&:inspect).join(", ")}"
        end

        NEREngine.deprecated_backend(backend, model)
        @model_dir = model_dir && File.expand_path(model_dir.to_s)
        @files     = @model_dir ? nil : ModelFiles.new(PF::MODEL_REPO, revision: revision, cache_dir: cache_dir)
        @threads   = threads
        @mutex     = Mutex.new
        @session   = nil
        @tokenizer = nil
        @byte_lengths = {}
      end

      # @return [Symbol] weight format
      attr_reader :dtype

      class << self
        # True once the "gems not installed" warning has been printed (once per process).
        # @api private
        attr_accessor :missing_warned
      end

      # Warns that +ner_backend+ / +ner_model+ no longer have an effect.
      # @api private
      def self.deprecated_backend(backend, model)
        return if backend.nil? && model.nil?

        warn "[PromptSanitizer] ner_backend / ner_model are deprecated and ignored: " \
             "SMART mode now uses OpenAI Privacy Filter (gems onnxruntime and tokenizers)."
      end

      # True when the onnxruntime and tokenizers gems can be loaded.
      def available?
        _require_dependencies
        true
      rescue LoadError
        false
      end

      # Loads (and if needed downloads) the model now instead of on the first
      # #detect call, e.g. from a Rails initializer.
      # @return [self]
      def load!
        _ensure_loaded
        self
      end

      # Detect entities in +text+ and return Array<DetectedEntity>.
      # Returns [] (with a warning, once per process) when the gems are not installed.
      def detect(text)
        return [] if text.nil? || text.empty?
        return [] unless _ensure_loaded

        utf8 = _utf8(text)
        ids  = @tokenizer.encode(utf8, add_special_tokens: false).ids
        return [] if ids.empty?

        logprobs = _logprobs(ids)
        labels   = PF.viterbi(logprobs)
        starts, ends = PF.token_char_ranges(ids.map { |id| _byte_length(id) }, utf8)
        PF.char_spans(PF.labels_to_spans(labels), starts, ends, utf8).map do |cat, a, z, ts, te|
          DetectedEntity.new(
            entity_type: PF::ENTITY_MAP.fetch(cat),
            original: utf8[a...z],
            replacement: nil,
            start_pos: a,
            end_pos: z,
            confidence: PF.span_confidence(logprobs, labels, ts, te),
            layer: :ner
          )
        end
      end

      private

      def _require_dependencies
        require "onnxruntime"
        require "tokenizers"
      end

      # Returns false when the gems are missing; raises on any other failure.
      def _ensure_loaded
        return true if @session

        @mutex.synchronize do
          return true if @session

          begin
            _require_dependencies
          rescue LoadError => e
            _warn_missing(e)
            return false
          end
          _load
        end
        true
      end

      def _load
        tokenizer_path = _file(PF::TOKENIZER_FILE)
        graph, *data = PF::DTYPE_FILES.fetch(@dtype)
        graph_path = _file(graph)
        data.each { |name| _file(name) } # external weights must sit next to the graph
        tokenizer = Tokenizers.from_file(tokenizer_path)
        options = @threads ? { intra_op_num_threads: @threads } : {}
        session = OnnxRuntime::InferenceSession.new(graph_path, **options)
        @special    = tokenizer.added_tokens_decoder.transform_values(&:content)
        @tokenizer  = tokenizer
        @session    = session
      end

      def _file(name)
        return @files.fetch(name) unless @model_dir

        path = File.join(@model_dir, name)
        raise ConfigurationError, "Privacy Filter file not found: #{path}" unless File.file?(path)

        path
      end

      def _warn_missing(error)
        return if NEREngine.missing_warned

        NEREngine.missing_warned = true
        warn "[PromptSanitizer] NER layer skipped: #{error.message}. " \
             "Add gem \"onnxruntime\" and gem \"tokenizers\" to use SMART / FULL mode NER."
      end

      def _byte_length(id)
        @byte_lengths[id] ||= if (literal = @special[id])
                                PF.token_byte_length(literal, special: true)
                              else
                                PF.token_byte_length(@tokenizer.id_to_token(id).to_s)
                              end
      end

      # Per-token log-softmax scores, computed window by window.
      def _logprobs(ids)
        rows = []
        PF.windows(ids.size).each do |lo, a, z, hi|
          chunk = ids[lo...hi]
          feed = { "input_ids" => [chunk], "attention_mask" => [Array.new(chunk.size, 1)] }
          logits = @session.run(["logits"], feed)[0][0]
          logits[(a - lo)...(z - lo)].each do |row|
            m = row.max
            shifted = row.map { |x| x - m }
            lse = Math.log(shifted.sum { |x| Math.exp(x) })
            rows << shifted.map { |x| x - lse }
          end
        end
        rows
      end

      def _utf8(text)
        s = text.encoding == Encoding::UTF_8 ? text : text.encode(Encoding::UTF_8, invalid: :replace, undef: :replace)
        s.valid_encoding? ? s : s.scrub
      end
    end
  end
end
