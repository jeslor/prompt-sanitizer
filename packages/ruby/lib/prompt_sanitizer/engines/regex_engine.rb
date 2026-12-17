# frozen_string_literal: true

module PromptSanitizer
  module Engines
    # Layer 1: structured PII (email, phone, SSN, payment cards, IBAN, IP and
    # MAC addresses, URLs, crypto addresses, and labelled dates of birth,
    # passport numbers and ZIP codes). The built-in patterns come from
    # spec/patterns.json, shared with the Python and JavaScript packages.
    class RegexEngine
      def self.luhn_valid?(card) = Scan.luhn_valid?(card)
      def self.iban_valid?(iban) = Scan.iban_valid?(iban)

      def initialize
        @patterns = Scan.builtin(:regex)
      end

      # Register a custom pattern. +regex+ may be a Regexp or a String.
      def add_pattern(entity_type, regex, confidence: 0.80, validator: nil)
        regex = Regexp.new(regex) if regex.is_a?(String)
        @patterns << Scan::Compiled.new(
          entity_type: entity_type,
          regex: regex,
          confidence: confidence,
          group: 0,
          validator: validator
        )
      end

      def detect(text)
        Scan.scan(@patterns, text, :regex)
      end
    end
  end
end
