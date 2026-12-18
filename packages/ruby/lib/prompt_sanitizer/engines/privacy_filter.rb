# frozen_string_literal: true

module PromptSanitizer
  module Engines
    # Decoding for the OpenAI Privacy Filter model (pure Ruby, no dependencies).
    #
    # The model tags each token with one of 33 BIOES classes. This module turns
    # per-token log-probabilities into character spans the same way OpenAI's
    # reference implementation does (opf/_core/decoding.py and spans.py in
    # github.com/openai/privacy-filter):
    #
    # 1. constrained Viterbi decoding over the legal BIOES transitions,
    # 2. token labels -> token spans,
    # 3. token byte ranges -> character ranges, trimmed of surrounding whitespace.
    #
    # The constants and the conformance cases are shared with the Python and
    # JavaScript packages through spec/ner.json at the repository root.
    module PrivacyFilter # rubocop:disable Metrics/ModuleLength -- one cohesive port of the reference decoder
      MODEL_REPO     = "openai/privacy-filter"
      MODEL_REVISION = "7ffa9a043d54d1be65afb281eddf0ffbe629385b"
      DEFAULT_DTYPE  = :q4

      # ONNX files per weight format, as published in the model repository.
      DTYPE_FILES = {
        q4: %w[onnx/model_q4.onnx onnx/model_q4.onnx_data],
        q4f16: %w[onnx/model_q4f16.onnx onnx/model_q4f16.onnx_data],
        quantized: %w[onnx/model_quantized.onnx onnx/model_quantized.onnx_data],
        fp16: %w[onnx/model_fp16.onnx onnx/model_fp16.onnx_data onnx/model_fp16.onnx_data_1],
        fp32: %w[onnx/model.onnx onnx/model.onnx_data onnx/model.onnx_data_1 onnx/model.onnx_data_2]
      }.freeze
      TOKENIZER_FILE = "tokenizer.json"

      CATEGORIES = %w[
        account_number private_address private_date private_email
        private_person private_phone private_url secret
      ].freeze
      # Class index -> label, in the model's output order: O, then B/I/E/S per category.
      LABELS     = (["O"] + CATEGORIES.flat_map { |c| %w[B I E S].map { |t| "#{t}-#{c}" } }).freeze
      NUM_LABELS = LABELS.size

      ENTITY_MAP = {
        "account_number" => EntityType::BANK_ACCOUNT,
        "private_address" => EntityType::ADDRESS,
        "private_date" => EntityType::DATE,
        "private_email" => EntityType::EMAIL,
        "private_person" => EntityType::PERSON,
        "private_phone" => EntityType::PHONE,
        "private_url" => EntityType::URL,
        "secret" => EntityType::SECRET
      }.freeze

      # Span confidence is this times the geometric-mean token probability, so a
      # model span never outranks a validated pattern (0.95-0.99) on overlap.
      CONFIDENCE_SCALE = 0.9

      # Long inputs run in windows: each window scores WINDOW_CORE tokens and sees
      # WINDOW_CONTEXT extra tokens on each side (the model's attention band is 128).
      WINDOW_CORE    = 512
      WINDOW_CONTEXT = 128

      # Viterbi transition biases from the published viterbi_calibration.json
      # ("default" operating point). All zero in the current release.
      BIAS_BACKGROUND_STAY     = 0.0
      BIAS_BACKGROUND_TO_START = 0.0
      BIAS_INSIDE_TO_CONTINUE  = 0.0
      BIAS_INSIDE_TO_END       = 0.0
      BIAS_END_TO_BACKGROUND   = 0.0
      BIAS_END_TO_START        = 0.0

      NEG = -1e9
      END_LIKE = (0...CATEGORIES.size).flat_map { |k| [3 + (4 * k), 4 + (4 * k)] }.freeze # E, S
      # Python's str.isspace: Unicode White_Space plus the ASCII separators 0x1C-0x1F.
      SPACE = /\A[[:space:]\u001c-\u001f]\z/

      module_function

      # Best legal BIOES label path for +logprobs+ ([tokens][NUM_LABELS]).
      #
      # Equivalent to the reference's dense CRF Viterbi (start, transition and
      # end scores of 0 for legal moves, -1e9 otherwise; ties go to the lowest
      # class index), computed in O(tokens x labels) using the transition
      # structure:
      #
      # * O, B-x and S-x may follow O or any E-/S- label;
      # * I-x and E-x may follow only B-x or I-x.
      def viterbi(logprobs) # rubocop:disable Metrics/AbcSize,Metrics/MethodLength
        n = logprobs.size
        return [] if n.zero?

        first = logprobs[0]
        score = Array.new(NUM_LABELS) do |j|
          first[j].to_f + (j.zero? || [0, 3].include?((j - 1) % 4) ? 0.0 : NEG)
        end
        back = []
        (1...n).each do |t|
          row = logprobs[t]
          best_end = END_LIKE[0]
          END_LIKE.each { |i| best_end = i if score[i] > score[best_end] }
          ptr = Array.new(NUM_LABELS, 0)
          new = Array.new(NUM_LABELS, 0.0)

          # -> O
          a = score[0] + BIAS_BACKGROUND_STAY
          b = score[best_end] + BIAS_END_TO_BACKGROUND
          ptr[0], new[0] = a >= b ? [0, a] : [best_end, b]
          # -> B-x / S-x
          a = score[0] + BIAS_BACKGROUND_TO_START
          b = score[best_end] + BIAS_END_TO_START
          start_ptr, start_val = a >= b ? [0, a] : [best_end, b]
          CATEGORIES.size.times do |k|
            bi = 1 + (4 * k)
            ii = bi + 1
            ei = bi + 2
            si = bi + 3
            ptr[bi] = ptr[si] = start_ptr
            new[bi] = new[si] = start_val
            # -> I-x / E-x, from B-x or I-x
            src = score[bi] >= score[ii] ? bi : ii
            ptr[ii] = ptr[ei] = src
            new[ii] = score[src] + BIAS_INSIDE_TO_CONTINUE
            new[ei] = score[src] + BIAS_INSIDE_TO_END
          end
          NUM_LABELS.times { |j| new[j] += row[j].to_f }
          back << ptr
          score = new
        end

        unless score.any?(&:finite?)
          return logprobs.map { |r| (0...NUM_LABELS).max_by { |j| [r[j].to_f, -j] } }
        end

        final = score.each_with_index.map { |s, j| s + (j.zero? || [2, 3].include?((j - 1) % 4) ? 0.0 : NEG) }
        last = 0
        (1...NUM_LABELS).each { |j| last = j if final[j] > final[last] }
        path = [last]
        back.reverse_each do |p|
          last = p[last]
          path << last
        end
        path.reverse
      end

      # Token label ids -> [category, token_start, token_end] spans.
      def labels_to_spans(labels) # rubocop:disable Metrics/MethodLength
        spans   = []
        current = nil
        start   = 0
        labels.each_with_index do |label, i|
          if label.zero?
            spans << [current, start, i] if current
            current = nil
            next
          end
          tag = "BIES"[(label - 1) % 4]
          cat = CATEGORIES[(label - 1) / 4]
          case tag
          when "S"
            spans << [current, start, i] if current
            spans << [cat, i, i + 1]
            current = nil
          when "B"
            spans << [current, start, i] if current
            current = cat
            start = i
          when "I"
            if current != cat
              spans << [current, start, i] if current
              current = cat
              start = i
            end
          else # E
            if current == cat
              spans << [cat, start, i + 1]
            else
              spans << [current, start, i] if current
              spans << [cat, i, i + 1]
            end
            current = nil
          end
        end
        spans << [current, start, labels.size] if current
        spans
      end

      # Character (code point) range of each token in +text+, given the byte
      # length of each token. A token that covers only part of a character's
      # bytes is widened to the whole character.
      #
      # @return [Array(Array<Integer>, Array<Integer>)] starts, ends
      def token_char_ranges(token_byte_lengths, text)
        char_byte_starts = []
        char_byte_ends   = []
        cursor = 0
        text.each_char do |ch|
          char_byte_starts << cursor
          cursor += ch.bytesize
          char_byte_ends << cursor
        end
        n = char_byte_ends.size
        starts = []
        ends   = []
        cursor = 0
        token_byte_lengths.each do |len|
          lo = cursor
          hi = cursor + len
          cursor = hi
          a = char_byte_ends.bsearch_index { |x| x > lo } || n     # bisect_right
          z = char_byte_starts.bsearch_index { |x| x >= hi } || n  # bisect_left
          starts << a
          ends << [a, z].max
        end
        [starts, ends]
      end

      # Token spans -> [category, char_start, char_end, token_start, token_end],
      # trimmed of leading/trailing whitespace; empty spans are dropped.
      def char_spans(spans, starts, ends, text)
        chars = text.chars
        spans.filter_map do |cat, ts, te|
          a = starts[ts]
          z = ends[te - 1]
          a += 1 while a < z && SPACE.match?(chars[a])
          z -= 1 while z > a && SPACE.match?(chars[z - 1])
          [cat, a, z, ts, te] if z > a
        end
      end

      # CONFIDENCE_SCALE x geometric-mean probability of the span's labels.
      def span_confidence(logprobs, labels, start, stop)
        mean = (start...stop).sum { |t| logprobs[t][labels[t]].to_f } / (stop - start)
        (CONFIDENCE_SCALE * Math.exp(mean)).round(4)
      end

      # [lo, core_start, core_end, hi] windows covering 0...n_tokens: the model
      # runs on tokens lo...hi and its rows for core_start...core_end are kept.
      def windows(n_tokens)
        (0...n_tokens).step(WINDOW_CORE).map do |core_start|
          core_end = [n_tokens, core_start + WINDOW_CORE].min
          [[0, core_start - WINDOW_CONTEXT].max, core_start, core_end, [n_tokens, core_end + WINDOW_CONTEXT].min]
        end
      end

      # The GPT-2 byte -> printable-character table used by byte-level BPE vocabularies.
      def bytes_to_unicode
        bs = (33..126).to_a + (161..172).to_a + (174..255).to_a
        cs = bs.dup
        n = 0
        256.times do |b|
          next if bs.include?(b)

          bs << b
          cs << (256 + n)
          n += 1
        end
        bs.zip(cs.map { |c| c.chr(Encoding::UTF_8) }).to_h
      end

      # Byte length of a vocabulary token. Byte-level BPE pieces spell one byte
      # per character; added (special) tokens are literal text.
      def token_byte_length(token, special: false)
        special ? token.bytesize : token.length
      end
    end
  end
end
