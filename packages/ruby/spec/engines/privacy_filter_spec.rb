# frozen_string_literal: true

require "json"

# The OpenAI Privacy Filter decoder, checked against spec/ner.json (shared with
# Python and JavaScript).
NER_SPEC_FILE = File.expand_path("../../../../spec/ner.json", __dir__)

RSpec.describe PromptSanitizer::Engines::PrivacyFilter do
  pf = described_class
  ner_spec = File.file?(NER_SPEC_FILE) ? JSON.parse(File.read(NER_SPEC_FILE)) : nil

  def emissions(spec, tokens)
    default = spec["decoder"]["defaultScore"]
    tokens.map do |tok|
      row = Array.new(described_class::NUM_LABELS, default)
      tok.each { |label, value| row[described_class::LABELS.index(label)] = value }
      row
    end
  end

  context "with spec/ner.json", if: ner_spec do
    it "has the spec's constants" do
      model = ner_spec["model"]
      expect(pf::LABELS).to eq(ner_spec["labels"])
      expect(pf::ENTITY_MAP.transform_values { |v| v.to_s.upcase }).to eq(ner_spec["entityMap"])
      expect(model["repo"]).to eq(pf::MODEL_REPO)
      expect(model["revision"]).to eq(pf::MODEL_REVISION)
      expect(model["defaultDtype"]).to eq(pf::DEFAULT_DTYPE.to_s)
      expect(pf::DTYPE_FILES.transform_keys(&:to_s)).to eq(model["files"])
      expect(pf::CONFIDENCE_SCALE).to eq(ner_spec["confidenceScale"])
      expect([pf::WINDOW_CORE, pf::WINDOW_CONTEXT]).to eq(ner_spec["window"].values_at("core", "context"))
    end

    (ner_spec ? ner_spec["decoder"]["cases"] : []).each do |c|
      it "decodes #{c["name"]}" do
        logprobs = emissions(ner_spec, c["tokens"])
        labels = pf.viterbi(logprobs)
        expect(labels.map { |i| pf::LABELS[i] }).to eq(c["labels"])
        spans = pf.labels_to_spans(labels).map { |cat, a, z| [cat, a, z, pf.span_confidence(logprobs, labels, a, z)] }
        expect(spans).to eq(c["spans"])
      end
    end

    (ner_spec ? ner_spec["spans"]["cases"] : []).each do |c|
      it "groups labels: #{c["name"]}" do
        labels = c["labels"].map { |name| pf::LABELS.index(name) }
        expect(pf.labels_to_spans(labels)).to eq(c["spans"])
      end
    end

    it "maps token bytes to code-point offsets" do
      off = ner_spec["offsets"]
      lengths = off["tokenBytes"].map { |h| h.length / 2 }
      starts, ends = pf.token_char_ranges(lengths, off["text"])
      got = pf.char_spans(off["tokenSpans"], starts, ends, off["text"]).map { |c, a, z, _, _| [c, a, z] }
      expect(got).to eq(off["chars"])
    end
  end

  it "matches a plain dense Viterbi on random scores" do
    neg = -1e9
    k = pf::NUM_LABELS
    legal = lambda do |i, j|
      if i.zero? || [2, 3].include?((i - 1) % 4) # O, E, S
        j.zero? || [0, 3].include?((j - 1) % 4)
      else
        (j - 1) / 4 == (i - 1) / 4 && [1, 2].include?((j - 1) % 4)
      end
    end
    dense = lambda do |lp|
      score = (0...k).map { |j| lp[0][j] + (j.zero? || [0, 3].include?((j - 1) % 4) ? 0 : neg) }
      back = []
      (1...lp.size).each do |t|
        ptr = (0...k).map { |j| (0...k).max_by { |i| [score[i] + (legal.(i, j) ? 0 : neg), -i] } }
        score = (0...k).map { |j| score[ptr[j]] + (legal.(ptr[j], j) ? 0 : neg) + lp[t][j] }
        back << ptr
      end
      final = score.each_with_index.map { |s, j| s + (j.zero? || [2, 3].include?((j - 1) % 4) ? 0 : neg) }
      last = (0...k).max_by { |j| [final[j], -j] }
      path = [last]
      back.reverse_each { |p| path << (last = p[last]) }
      path.reverse
    end

    expect(pf.viterbi([])).to eq([])
    rng = Random.new(7)
    choices = [-0.1, -1.0, -3.0, -8.0]
    40.times do
      lp = Array.new(rng.rand(1..11)) { Array.new(k) { choices[rng.rand(4)] } }
      expect(pf.viterbi(lp)).to eq(dense.(lp))
    end
  end

  it "covers every token exactly once with its windows" do
    [1, 511, 512, 513, 1500, 4096].each do |n|
      seen = []
      pf.windows(n).each do |lo, a, z, hi|
        expect(lo <= a && a < z && z <= hi && hi <= n).to be true
        expect(a - lo <= pf::WINDOW_CONTEXT && hi - z <= pf::WINDOW_CONTEXT).to be true
        seen.concat((a...z).to_a)
      end
      expect(seen).to eq((0...n).to_a)
    end
  end

  it "builds the GPT-2 byte table" do
    table = pf.bytes_to_unicode
    expect(table.keys.sort).to eq((0..255).to_a)
    expect(table.values.uniq.size).to eq(256)
    expect([table["A".ord], table[" ".ord]]).to eq(%w[A Ġ])
  end

  it "measures byte-level and special tokens" do
    expect(pf.token_byte_length("ĠÃľ")).to eq(3)
    expect(pf.token_byte_length("<|ü|>", special: true)).to eq(6)
  end

  it "trims Unicode whitespace like Python's str.isspace" do
    text = " Ada \u001f"
    expect(pf.char_spans([["private_person", 0, 1]], [0], [text.length], text)).to eq([["private_person", 1, 4, 0, 1]])
  end
end
