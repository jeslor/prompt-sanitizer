# frozen_string_literal: true

module PromptSanitizer
  module Mode
    # Regex + secrets only. Sub-millisecond. Zero dependencies.
    # Catches: email, phone, SSN, credit card, IBAN, IP, crypto, MAC, URL,
    # API keys, JWTs, bearer tokens, AWS keys, DB connection strings,
    # private keys, passport, driving licence, date-of-birth.
    FAST = :fast

    # FAST + local NER with OpenAI Privacy Filter (ONNX Runtime, CPU).
    # Additionally catches: names, street addresses, account numbers, secrets,
    # and emails / phones / URLs / dates that patterns miss.
    # Requires: gem "onnxruntime", gem "tokenizers" (model ~0.9 GB, downloaded once)
    SMART = :smart

    # Everything in SMART plus synthetic replacements and audit logging.
    # Requires: gem "onnxruntime", gem "tokenizers", gem "faker"
    FULL = :full

    ALL = [FAST, SMART, FULL].freeze

    def self.valid?(mode)
      ALL.include?(mode)
    end
  end
end
