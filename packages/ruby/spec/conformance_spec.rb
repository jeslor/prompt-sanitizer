# frozen_string_literal: true

require "json"

# Cross-runtime conformance: the shared spec/ files at the repository root.
SPEC_DIR = File.expand_path("../../../spec", __dir__)

RSpec.describe "Conformance with spec/", if: File.directory?(SPEC_DIR) do
  def self.load_spec(name)
    JSON.parse(File.read(File.join(SPEC_DIR, name)))
  end

  load_spec("conformance.json")["cases"].each do |c|
    it "detects #{c["id"]}" do
      result = PromptSanitizer::Sanitizer.new(on_detect: :warn).sanitize(c["text"])
      got = result.entities.map { |e| { "type" => e.entity_type.to_s.upcase, "value" => e.original } }
      expect(got).to eq(c["entities"])
    end

    next unless c.key?("sanitized")

    it "sanitizes #{c["id"]}" do
      expect(PromptSanitizer::Sanitizer.new.sanitize(c["text"]).text).to eq(c["sanitized"])
    end
  end

  it "has exactly the spec's entity names" do
    names = self.class.load_spec("entities.json")["entities"].map { |e| e["name"] }
    expect(PromptSanitizer::EntityType::ALL.map { |t| t.to_s.upcase }.sort).to eq(names.sort)
  end

  it "has the spec's placeholder-only types" do
    expected = self.class.load_spec("entities.json")["placeholderOnly"]
    actual = PromptSanitizer::SyntheticEngine::PLACEHOLDER_ONLY_TYPES.map { |t| t.to_s.upcase }
    expect(actual.sort).to eq(expected.sort)
  end
end
