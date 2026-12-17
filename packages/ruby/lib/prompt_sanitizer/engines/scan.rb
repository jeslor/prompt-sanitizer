# frozen_string_literal: true

module PromptSanitizer
  module Engines
    # Shared matching loop and checksum validators for the regex and secrets
    # engines. Built-in patterns come from spec/patterns.json via the generated
    # builtin_patterns.rb.
    module Scan
      Compiled = Struct.new(:entity_type, :regex, :confidence, :group, :validator, keyword_init: true)

      module_function

      # Luhn checksum, used for payment card numbers.
      def luhn_valid?(card)
        digits = card.gsub(/\D/, "").chars.map(&:to_i)
        return false if digits.size < 13

        total = digits.reverse.each_with_index.sum do |d, i|
          next d unless i.odd?

          doubled = d * 2
          doubled > 9 ? doubled - 9 : doubled
        end
        (total % 10).zero?
      end

      # IBAN mod-97 check.
      def iban_valid?(iban)
        raw = iban.gsub(/[\s-]/, "").upcase
        return false unless raw.length.between?(15, 34) && raw.match?(/\A[A-Z0-9]+\z/)

        rearranged = raw[4..] + raw[0..3]
        numeric    = rearranged.chars.map { |c| c.match?(/[A-Z]/) ? (c.ord - 55).to_s : c }.join
        (numeric.to_i % 97) == 1
      end

      VALIDATORS = {
        luhn: ->(value) { luhn_valid?(value) },
        iban: ->(value) { iban_valid?(value) }
      }.freeze

      # The built-in patterns for +layer+ (:regex or :secrets).
      def builtin(layer)
        BUILTIN_PATTERNS.select { |p| p.layer == layer }.map do |p|
          Compiled.new(
            entity_type: p.entity_type,
            regex: Regexp.new(p.source, p.ignore_case ? Regexp::IGNORECASE : nil),
            confidence: p.confidence,
            group: p.group,
            validator: p.validator && VALIDATORS.fetch(p.validator)
          )
        end
      end

      # Run each pattern over +text+. When a pattern has group 1 and that group
      # took part in the match, only the group is reported (e.g. the value of
      # password = "...", not the whole assignment).
      def scan(patterns, text, layer)
        safe_text = text.encode("UTF-8", invalid: :replace, undef: :replace, replace: "")
        entities  = []

        patterns.each do |pat|
          safe_text.scan(pat.regex) do
            m = Regexp.last_match
            g = pat.group.to_i.positive? && m[pat.group] ? pat.group : 0
            value = m[g]
            next if value.nil? || value.empty?
            next if pat.validator && !pat.validator.call(value)

            entities << DetectedEntity.new(
              entity_type: pat.entity_type,
              original: value,
              replacement: nil,
              start_pos: m.begin(g),
              end_pos: m.end(g),
              confidence: pat.confidence,
              layer: layer
            )
          end
        end

        entities
      end
    end
  end
end
