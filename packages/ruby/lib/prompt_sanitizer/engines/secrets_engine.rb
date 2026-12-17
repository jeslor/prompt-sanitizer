# frozen_string_literal: true

module PromptSanitizer
  module Engines
    # Layer 1: credentials — API keys, tokens, private keys, connection strings
    # and passwords. The built-in patterns come from spec/patterns.json, shared
    # with the Python and JavaScript packages.
    class SecretsEngine
      def initialize
        @patterns = Scan.builtin(:secrets)
      end

      # Register a custom secrets pattern. If it has a capturing group, only
      # group 1 is reported. +label+ is a description and is not used.
      def add_pattern(entity_type, regex, label: "custom secret", confidence: 0.85) # rubocop:disable Lint/UnusedMethodArgument
        @patterns << Scan::Compiled.new(
          entity_type: entity_type,
          regex: regex,
          confidence: confidence,
          group: 1, # falls back to the whole match when there is no group 1
          validator: nil
        )
      end

      def detect(text)
        Scan.scan(@patterns, text, :secrets)
      end
    end
  end
end
