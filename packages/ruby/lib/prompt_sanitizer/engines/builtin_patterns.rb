# frozen_string_literal: true

# Generated from spec/patterns.json by scripts/generate-patterns.mjs. Do not edit by hand.
# rubocop:disable Layout/LineLength, Metrics/ModuleLength

module PromptSanitizer
  module Engines
    BuiltinPattern = Struct.new(
      :id, :layer, :entity_type, :source, :ignore_case, :group, :confidence, :validator,
      keyword_init: true
    )

    BUILTIN_PATTERNS = [
      BuiltinPattern.new(
        id: "email",
        layer: :regex,
        entity_type: EntityType::EMAIL,
        source: "(?<![A-Za-z0-9._%+\\-])[A-Za-z0-9._%+\\-]{1,64}@[A-Za-z0-9\\-]{1,63}(?:\\.[A-Za-z0-9\\-]{1,63})*\\.[A-Za-z]{2,}(?![A-Za-z0-9_%+\\-@])",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "phone_us",
        layer: :regex,
        entity_type: EntityType::PHONE,
        source: "(?<!\\d)(?:\\+?1[\\s.\\-]?)?(?:\\([2-9]\\d{2}\\)|[2-9]\\d{2})[\\s.\\-]?\\d{3}[\\s.\\-]?\\d{4}(?!\\d)",
        ignore_case: false,
        group: 0,
        confidence: 0.85,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "phone_e164",
        layer: :regex,
        entity_type: EntityType::PHONE,
        source: "(?<![\\d+])\\+[1-9]\\d{6,14}(?!\\d)",
        ignore_case: false,
        group: 0,
        confidence: 0.8,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "phone_intl",
        layer: :regex,
        entity_type: EntityType::PHONE,
        source: "(?<![\\d+])\\+[1-9]\\d{0,3}(?:[\\s.\\-]\\d{2,4}){2,4}(?!\\d)",
        ignore_case: false,
        group: 0,
        confidence: 0.78,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "ssn",
        layer: :regex,
        entity_type: EntityType::SSN,
        source: "(?<!\\d)(?!000|666|9\\d{2})\\d{3}[\\s\\-](?!00)\\d{2}[\\s\\-](?!0000)\\d{4}(?!\\d)",
        ignore_case: false,
        group: 0,
        confidence: 0.95,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "credit_card",
        layer: :regex,
        entity_type: EntityType::CREDIT_CARD,
        source: "(?<!\\d)(?:4\\d{3}|5[1-5]\\d{2}|2[2-7]\\d{2}|6(?:011|5\\d{2})|3(?:0[0-5]|[68]\\d)\\d|35\\d{2})[\\s\\-]?\\d{4}[\\s\\-]?\\d{4}[\\s\\-]?\\d{1,4}(?:[\\s\\-]?\\d{3})?(?!\\d)",
        ignore_case: false,
        group: 0,
        confidence: 0.95,
        validator: :luhn
      ),
      BuiltinPattern.new(
        id: "credit_card_amex",
        layer: :regex,
        entity_type: EntityType::CREDIT_CARD,
        source: "(?<!\\d)3[47]\\d{2}[\\s\\-]?\\d{6}[\\s\\-]?\\d{5}(?!\\d)",
        ignore_case: false,
        group: 0,
        confidence: 0.95,
        validator: :luhn
      ),
      BuiltinPattern.new(
        id: "iban",
        layer: :regex,
        entity_type: EntityType::IBAN,
        source: "(?<![A-Za-z0-9])[A-Z]{2}\\d{2}(?:\\s?[A-Z0-9]{4}){2,7}\\s?[A-Z0-9]{1,4}(?![A-Za-z0-9])",
        ignore_case: true,
        group: 0,
        confidence: 0.92,
        validator: :iban
      ),
      BuiltinPattern.new(
        id: "ipv4",
        layer: :regex,
        entity_type: EntityType::IP_ADDRESS,
        source: "(?<![\\d.])(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?![\\d.]*\\d)",
        ignore_case: false,
        group: 0,
        confidence: 0.9,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "ipv6",
        layer: :regex,
        entity_type: EntityType::IP_ADDRESS,
        source: "(?<![:\\w])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,7}:|(?:[0-9a-f]{1,4}:){1,6}:[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,5}(?::[0-9a-f]{1,4}){1,2}|(?:[0-9a-f]{1,4}:){1,4}(?::[0-9a-f]{1,4}){1,3}|::(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4}|[0-9a-f]{1,4}::(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4}|::ffff(?::0{1,4})?:(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d))(?![:\\w])",
        ignore_case: true,
        group: 0,
        confidence: 0.9,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "mac",
        layer: :regex,
        entity_type: EntityType::MAC_ADDRESS,
        source: "(?<![:\\w\\-])(?:[0-9a-f]{2}[:\\-]){5}[0-9a-f]{2}(?![:\\w\\-])",
        ignore_case: true,
        group: 0,
        confidence: 0.9,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "url",
        layer: :regex,
        entity_type: EntityType::URL,
        source: "https?://[A-Za-z0-9\\-._~:/?\#\\[\\]@!$&'()*+,;=%]+(?<![.,;:!?'\")\\]])",
        ignore_case: true,
        group: 0,
        confidence: 0.85,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "bitcoin",
        layer: :regex,
        entity_type: EntityType::CRYPTO_ADDRESS,
        source: "(?<![A-Za-z0-9])(?:[13][a-km-zA-HJ-NP-Z1-9]{25,34}|bc1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{6,87})(?![A-Za-z0-9])",
        ignore_case: false,
        group: 0,
        confidence: 0.88,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "ethereum",
        layer: :regex,
        entity_type: EntityType::CRYPTO_ADDRESS,
        source: "(?<![A-Za-z0-9])0x[0-9a-fA-F]{40}(?![A-Za-z0-9])",
        ignore_case: false,
        group: 0,
        confidence: 0.92,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "date_of_birth",
        layer: :regex,
        entity_type: EntityType::DATE_OF_BIRTH,
        source: "(?<![A-Za-z])(?:DOB|D\\.O\\.B\\.?|date\\s+of\\s+birth|birth\\s*date|birthday|born(?:\\s+on)?)\\s*[:\\-]?\\s*((?:\\d{1,2}[/\\-.]\\d{1,2}[/\\-.]\\d{2,4}|\\d{4}[/\\-.]\\d{1,2}[/\\-.]\\d{1,2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{4}))(?!\\d)",
        ignore_case: true,
        group: 1,
        confidence: 0.9,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "passport",
        layer: :regex,
        entity_type: EntityType::PASSPORT,
        source: "(?<![A-Za-z])passport(?:\\s*(?:no\\.?|number|num|\#))?\\s*[:\#]?\\s*((?=[A-Z0-9]*\\d)[A-Z0-9]{6,9})(?![A-Z0-9])",
        ignore_case: true,
        group: 1,
        confidence: 0.85,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "zip_code_labelled",
        layer: :regex,
        entity_type: EntityType::ZIP_CODE,
        source: "(?<![A-Za-z])(?:zip(?:\\s*code)?|postal\\s*code)\\s*[:\#]?\\s*(\\d{5}(?:-\\d{4})?)(?!\\d)",
        ignore_case: true,
        group: 1,
        confidence: 0.85,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "zip_code_state",
        layer: :regex,
        entity_type: EntityType::ZIP_CODE,
        source: "(?<![A-Za-z])(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY),?\\s+(\\d{5}(?:-\\d{4})?)(?!\\d)",
        ignore_case: false,
        group: 1,
        confidence: 0.8,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "private_key",
        layer: :secrets,
        entity_type: EntityType::PRIVATE_KEY,
        source: "-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----(?:[\\s\\S]{0,20000}?-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----|(?:\\r?\\n[A-Za-z0-9+/=]{16,})*)",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "jwt",
        layer: :secrets,
        entity_type: EntityType::JWT,
        source: "(?<![A-Za-z0-9_\\-])eyJ[A-Za-z0-9_\\-]{10,}\\.eyJ[A-Za-z0-9_\\-]{10,}\\.[A-Za-z0-9_\\-]{10,}",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "bearer_token",
        layer: :secrets,
        entity_type: EntityType::BEARER_TOKEN,
        source: "(?<![A-Za-z])Bearer\\s+([A-Za-z0-9\\-_.~+/]{20,}=*)",
        ignore_case: true,
        group: 1,
        confidence: 0.92,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "aws_access_key",
        layer: :secrets,
        entity_type: EntityType::AWS_ACCESS_KEY,
        source: "(?<![A-Z0-9])(?:A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "aws_secret_key",
        layer: :secrets,
        entity_type: EntityType::AWS_SECRET_KEY,
        source: "(?:aws_?secret_?(?:access_?)?key|secret_?access_?key)[\"']?(?:\\s*[=:]\\s*|\\s+)[\"']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+])",
        ignore_case: true,
        group: 1,
        confidence: 0.97,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "anthropic_key",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_\\-])sk-ant-[A-Za-z0-9_\\-]{20,}",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "openai_key",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_\\-])sk-(?:proj-|svcacct-|admin-)?(?:(?=[A-Za-z_\\-]*\\d)[A-Za-z0-9_\\-]{20,}|[A-Za-z0-9]{32,})",
        ignore_case: false,
        group: 0,
        confidence: 0.97,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "github_token",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "github_fine_grained",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{60,}",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "gitlab_token",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])glpat-[A-Za-z0-9_\\-]{20,}",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "slack_token",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])xox[abeoprs]-[A-Za-z0-9\\-]{10,}",
        ignore_case: false,
        group: 0,
        confidence: 0.98,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "stripe_key",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{24,}",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "twilio_sid",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9])(?:AC|SK)[a-f0-9]{32}(?![A-Za-z0-9])",
        ignore_case: false,
        group: 0,
        confidence: 0.9,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "twilio_auth_token",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?:twilio_)?auth_?token[\"']?(?:\\s*[=:]\\s*|\\s+)[\"']?([a-f0-9]{32})(?![A-Za-z0-9])",
        ignore_case: true,
        group: 1,
        confidence: 0.97,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "google_api_key",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])AIza[A-Za-z0-9_\\-]{35}",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "sendgrid_key",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])SG\\.[A-Za-z0-9_\\-]{22}\\.[A-Za-z0-9_\\-]{43}",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "mailchimp_key",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9])[a-f0-9]{32}-us\\d{1,2}(?![A-Za-z0-9])",
        ignore_case: false,
        group: 0,
        confidence: 0.9,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "huggingface_token",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])hf_[A-Za-z0-9]{30,}",
        ignore_case: false,
        group: 0,
        confidence: 0.98,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "npm_token",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])",
        ignore_case: false,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "groq_key",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])gsk_[A-Za-z0-9]{40,}",
        ignore_case: false,
        group: 0,
        confidence: 0.98,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "xai_key",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9_])xai-[A-Za-z0-9]{40,}",
        ignore_case: false,
        group: 0,
        confidence: 0.98,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "db_connection",
        layer: :secrets,
        entity_type: EntityType::DB_CONNECTION,
        source: "(?<![A-Za-z])(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\\+srv)?|rediss?|mssql|sqlserver|oracle|clickhouse|cassandra|couchdb|neo4j|amqps?)://[^\\s'\"`<>]{8,}",
        ignore_case: true,
        group: 0,
        confidence: 0.99,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "password_assignment",
        layer: :secrets,
        entity_type: EntityType::PASSWORD,
        source: "(?<![A-Za-z0-9])(?:password|passwd|passphrase)[\"']?\\s*[=:]\\s*[\"']([^\"'\\s]{4,})[\"']",
        ignore_case: true,
        group: 1,
        confidence: 0.85,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "password_env",
        layer: :secrets,
        entity_type: EntityType::PASSWORD,
        source: "(?<![A-Za-z0-9])[A-Z0-9_]*(?:PASSWORD|PASSWD|PASSPHRASE)=([^\\s\\\"'`]{4,})",
        ignore_case: false,
        group: 1,
        confidence: 0.85,
        validator: nil
      ),
      BuiltinPattern.new(
        id: "generic_secret",
        layer: :secrets,
        entity_type: EntityType::API_KEY,
        source: "(?<![A-Za-z0-9])(?:secret[_\\-]?key|api[_\\-]?key|apikey|access[_\\-]?token|auth[_\\-]?token|refresh[_\\-]?token|private[_\\-]?key|client[_\\-]?secret|secret)[\"']?\\s*[=:]\\s*[\"']?([A-Za-z0-9_\\-.+/=]{16,})",
        ignore_case: true,
        group: 1,
        confidence: 0.8,
        validator: nil
      )
    ].freeze
  end
end
# rubocop:enable Layout/LineLength, Metrics/ModuleLength
