# frozen_string_literal: true

require "tmpdir"

FakePrivacyFilterEncoding = Struct.new(:ids)

# The NER engine runs with a fake tokenizer and ONNX session, so no model is
# downloaded. Set PROMPT_SANITIZER_TEST_MODEL=1 (with the onnxruntime and
# tokenizers gems installed) to also run against the real model.
RSpec.describe PromptSanitizer::Engines::NEREngine do
  pf = PromptSanitizer::Engines::PrivacyFilter

  # One token per whitespace-separated piece (with its leading space); ids are
  # stable across calls, like a real vocabulary.
  fake_tokenizer = Class.new do
    def initialize
      @ids    = {}
      @pieces = []
      @table  = PromptSanitizer::Engines::PrivacyFilter.bytes_to_unicode
    end

    attr_reader :pieces

    def encode(text, add_special_tokens: true)
      raise ArgumentError, "special tokens must be off" if add_special_tokens

      FakePrivacyFilterEncoding.new(text.scan(/\s*\S+|\s+/).map { |p| @ids[p] ||= (@pieces << p).size - 1 })
    end

    def id_to_token(id)
      @pieces[id].bytes.map { |b| @table[b] }.join
    end
  end

  # Tags every token that starts with an upper-case letter as part of a person.
  fake_session = Class.new do
    def initialize(tokenizer)
      @tokenizer = tokenizer
      @calls = []
    end

    attr_reader :calls

    def run(outputs, feed)
      raise ArgumentError unless outputs == ["logits"] && feed["attention_mask"][0].all?(1)

      ids = feed["input_ids"][0]
      @calls << ids.size
      tags = %w[B I E S].map { |t| PromptSanitizer::Engines::PrivacyFilter::LABELS.index("#{t}-private_person") }
      caps = ids.map { |id| @tokenizer.pieces[id].strip.match?(/\A\p{Lu}/) }
      rows = caps.each_with_index.map do |cap, n|
        row = Array.new(PromptSanitizer::Engines::PrivacyFilter::NUM_LABELS, -10.0)
        prev = n.positive? && caps[n - 1]
        nxt  = n + 1 < caps.size && caps[n + 1]
        tag = { [false, false] => tags[3], [false, true] => tags[0], [true, true] => tags[1], [true, false] => tags[2] }
        row[cap ? tag[[prev, nxt]] : 0] = 5.0
        row
      end
      [[rows]]
    end
  end

  let(:engine) do
    e = described_class.new
    tok = fake_tokenizer.new
    e.instance_variable_set(:@tokenizer, tok)
    e.instance_variable_set(:@session, fake_session.new(tok))
    e.instance_variable_set(:@special, {})
    e
  end

  after { described_class.missing_warned = false }

  describe "with a fake model" do
    it "reports spans with character offsets" do
      text = "please email  Ada Lovelace about it"
      ents = engine.detect(text)
      expect(ents.size).to eq(1)
      ent = ents.first
      expect(ent.entity_type).to eq(:person)
      expect(ent.original).to eq("Ada Lovelace")
      expect(text[ent.start_pos...ent.end_pos]).to eq("Ada Lovelace")
      expect(ent.layer).to eq(:ner)
      expect(ent.confidence).to be > 0.85
      expect(ent.confidence).to be <= pf::CONFIDENCE_SCALE
    end

    it "counts offsets in code points" do
      text = "😀 hi Ünal Øster 😀 ok"
      ent = engine.detect(text).first
      expect(ent.original).to eq("Ünal Øster")
      expect(text[ent.start_pos...ent.end_pos]).to eq("Ünal Øster")
      expect(ent.start_pos).to eq(5)
    end

    it "runs long texts in windows" do
      text = ((["word"] * 1200) + %w[Grace Hopper] + (["word"] * 10)).join(" ")
      expect(engine.detect(text).map(&:original)).to eq(["Grace Hopper"])
      expect(engine.instance_variable_get(:@session).calls).to eq([640, 768, 316])
    end

    it "returns [] for empty input" do
      expect(engine.detect("")).to eq([])
      expect(engine.detect(nil)).to eq([])
    end

    it "accepts non-UTF-8 strings" do
      text = "ask Alan Turing".encode("ISO-8859-1")
      expect(engine.detect(text).map(&:original)).to eq(["Alan Turing"])
    end

    it "returns itself from load!" do
      expect(engine.load!).to be(engine)
    end
  end

  describe "configuration" do
    it "rejects an unknown dtype" do
      expect { described_class.new(dtype: :int3) }.to raise_error(PromptSanitizer::ConfigurationError, /Unknown NER dtype/)
    end

    it "accepts dtype as a string" do
      expect(described_class.new(dtype: "fp16").dtype).to eq(:fp16)
    end

    it "warns that the old backend options are ignored" do
      expect { described_class.new(backend: :mitie) }.to output(/deprecated and ignored/).to_stderr
    end

    it "requires a commit hash as revision" do
      expect { described_class.new(revision: "main") }.to raise_error(PromptSanitizer::ConfigurationError, /commit hash/)
    end

    it "names the missing file in model_dir" do
      e = described_class.new(model_dir: Dir.mktmpdir)
      allow(e).to receive(:_require_dependencies).and_return(true)
      expect { e.detect("hello") }.to raise_error(PromptSanitizer::ConfigurationError, /tokenizer\.json/)
    end
  end

  describe "without the onnxruntime / tokenizers gems" do
    let(:missing) do
      e = described_class.new
      allow(e).to receive(:_require_dependencies).and_raise(LoadError, "cannot load such file -- onnxruntime")
      e
    end

    it "warns once per process and returns []" do
      expect { expect(missing.detect("Ada Lovelace")).to eq([]) }.to output(/NER layer skipped.*onnxruntime/).to_stderr
      expect { missing.detect("Ada Lovelace") }.not_to output.to_stderr
      expect { described_class.new.tap { |e| allow(e).to receive(:_require_dependencies).and_raise(LoadError) }.detect("x") }
        .not_to output.to_stderr
    end

    it "is not available" do
      expect(missing.available?).to be false
    end
  end

  describe "in a Sanitizer" do
    it "uses the given engine" do
      s = PromptSanitizer::Sanitizer.new(mode: :smart, ner: engine)
      expect(s.ner).to be(engine)
      expect(s.sanitize("ask Alan Turing for alan@example.com").text).to eq("ask [PERSON_1] for [EMAIL_1]")
    end

    it "builds an engine from options" do
      s = PromptSanitizer::Sanitizer.new(mode: :full, ner: { "dtype" => :q4f16 })
      expect(s.ner.dtype).to eq(:q4f16)
    end

    it "has no engine in FAST mode" do
      expect(PromptSanitizer::Sanitizer.new(ner: engine).ner).to be_nil
    end

    it "rejects other ner values" do
      expect { PromptSanitizer::Sanitizer.new(mode: :smart, ner: :informers) }
        .to raise_error(PromptSanitizer::ConfigurationError, /ner:/)
    end

    it "warns about ner_backend" do
      expect { PromptSanitizer::Sanitizer.new(ner_backend: :informers) }.to output(/deprecated/).to_stderr
    end
  end

  describe "with the real model", if: ENV["PROMPT_SANITIZER_TEST_MODEL"] == "1" do
    it "finds a name and an address" do
      text = "Hi, I'm Alice Walker and I live at 221B Baker Street, London NW1 6XE."
      found = described_class.new.detect(text).map { |e| [e.entity_type, e.original] }
      expect(found).to include([:person, "Alice Walker"], [:address, "221B Baker Street, London NW1 6XE"])
    end
  end
end
