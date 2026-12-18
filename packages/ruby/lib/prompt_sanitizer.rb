# frozen_string_literal: true

require_relative "prompt_sanitizer/version"

module PromptSanitizer
  class Error              < StandardError; end
  class ConfigurationError < Error; end
  class ModeError          < Error; end

  # Raised when on_detect: :block and PII is found.
  # @example
  #   rescue PromptSanitizer::PIIDetectedError => e
  #     e.entities  # => Array<DetectedEntity>
  class PIIDetectedError < Error
    attr_reader :entities

    def initialize(entities)
      @entities = entities
      types = entities.map { |e| e.entity_type }.uniq.join(", ")
      super("PII detected and blocked (types: #{types})")
    end
  end

  # Raised when a replacement token already maps to a *different* original
  # value inside a Vault.
  #
  # This should only happen if a vault was hydrated from a persisted
  # snapshot without correctly restoring/reconciling its counters. It is
  # a loud failure by design: silently overwriting the mapping would make
  # an old placeholder deanonymize to the wrong value.
  class VaultCollisionError < Error
    attr_reader :replacement, :existing_original, :incoming_original

    def initialize(replacement, existing_original, incoming_original)
      @replacement       = replacement
      @existing_original = existing_original
      @incoming_original = incoming_original
      super(
        "Replacement token #{replacement.inspect} is already mapped to a different " \
        "original value. This usually means a Vault's counters were not " \
        "restored correctly from a persisted snapshot."
      )
    end
  end

  # Raised when a VaultStore load/save/delete fails, or a snapshot's version is unsupported.
  class VaultStoreError < Error; end

  # ── Configuration ──────────────────────────────────────────────────────────

  class Configuration
    # Detection mode: :fast, :smart, :full
    attr_accessor :mode

    # NER engine options for :smart / :full mode, e.g. { dtype: :q4,
    # model_dir: "/models/privacy-filter" }, or a shared Engines::NEREngine.
    # nil (default) uses the default engine.
    attr_accessor :ner

    # Deprecated and ignored: SMART mode always uses OpenAI Privacy Filter.
    attr_accessor :ner_backend, :ner_model

    # Vault persistence: :memory (default), :rails_cache, :active_record
    attr_accessor :vault_store

    # Audit log backend: :none (default), :memory, :active_record
    attr_accessor :audit_log

    # Locale for synthetic replacements (Faker locale string, e.g. "en", "fr")
    attr_accessor :locale

    def initialize
      @mode        = :fast
      @ner         = nil
      @ner_backend = nil
      @ner_model   = nil
      @vault_store = :memory
      @audit_log   = :none
      @locale      = "en"
    end
  end

  # ── Global helpers ──────────────────────────────────────────────────────────

  class << self
    def configuration
      @configuration ||= Configuration.new
    end

    # PromptSanitizer.configure do |config|
    #   config.mode = :smart
    # end
    def configure
      yield configuration
    end

    # Returns (and memoises) a Sanitizer built from the global configuration.
    # Safe to call from multiple threads once initialised.
    def sanitizer
      @sanitizer ||= Sanitizer.new(
        mode:        configuration.mode,
        ner:         configuration.ner,
        ner_backend: configuration.ner_backend,
        ner_model:   configuration.ner_model,
        audit_log:   configuration.audit_log,
        locale:      configuration.locale,
        vault_store: _resolve_vault_store(configuration.vault_store)
      )
    end

    # Reset global state — intended for use in tests only.
    def reset!
      @configuration = nil
      @sanitizer     = nil
    end

    private

    # Resolves Configuration#vault_store into a VaultStore::Base instance.
    # Accepts a pre-built instance directly (duck-typed, same convention as
    # audit_log), or the built-in :memory symbol. :rails_cache /
    # :active_record are documented for future Rails-side backends but have
    # no built-in resolution yet — pass an instance for those today.
    def _resolve_vault_store(value)
      case value
      when :memory
        VaultStore::MemoryVaultStore.new
      when :none, nil
        nil
      else
        value
      end
    end
  end
end

# Auto-require remaining library files (loaded after the module is defined
# so they can reference PromptSanitizer constants without forward-ref errors).
require_relative "prompt_sanitizer/entities"
require_relative "prompt_sanitizer/modes"
require_relative "prompt_sanitizer/result"
require_relative "prompt_sanitizer/vault"
require_relative "prompt_sanitizer/vault_store/base"
require_relative "prompt_sanitizer/vault_store/memory_vault_store"
require_relative "prompt_sanitizer/vault_store/file_vault_store"
require_relative "prompt_sanitizer/engines/builtin_patterns"
require_relative "prompt_sanitizer/engines/scan"
require_relative "prompt_sanitizer/engines/regex_engine"
require_relative "prompt_sanitizer/engines/secrets_engine"
require_relative "prompt_sanitizer/engines/privacy_filter"
require_relative "prompt_sanitizer/engines/model_files"
require_relative "prompt_sanitizer/engines/ner_engine"
require_relative "prompt_sanitizer/synthetic"
require_relative "prompt_sanitizer/audit/base"
require_relative "prompt_sanitizer/audit/memory_audit_log"
require_relative "prompt_sanitizer/session"
require_relative "prompt_sanitizer/sanitizer"

# Rails integrations — loaded only when Rails is present.
if defined?(Rails)
  require_relative "prompt_sanitizer/railtie"
  require_relative "prompt_sanitizer/integrations/middleware"
  require_relative "prompt_sanitizer/integrations/action_controller"
  require_relative "prompt_sanitizer/integrations/active_job"
end
