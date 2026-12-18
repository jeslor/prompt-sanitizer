# frozen_string_literal: true

# Prints what prompt-sanitizer (Ruby) would mask in each text.
#
#   bundle exec ruby detect.rb <fast|smart> <samples.json> <out.json>
#
# samples.json: [{ "id", "text" }, ...]
# out.json:     [{ "spans": [[start, end], ...], "ms": number }, ...]  (code-point offsets)
#
# Used by ../python/run_accuracy.py (tools rb-fast, rb-smart), which scores
# the spans. SMART mode needs the onnxruntime and tokenizers gems (see Gemfile).

require "bundler/setup"
require "json"
require "prompt_sanitizer"

mode, input, output = ARGV
abort "usage: ruby detect.rb <fast|smart> <samples.json> <out.json>" unless %w[fast smart].include?(mode) && input && output

sanitizer = PromptSanitizer::Sanitizer.new(mode: mode.to_sym, on_detect: :warn)
sanitizer.sanitize("warm-up: Ada Lovelace, ada@example.com") # loads the model in smart mode

out = JSON.parse(File.read(input)).map do |sample|
  t = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  result = sanitizer.sanitize(sample["text"])
  ms = (Process.clock_gettime(Process::CLOCK_MONOTONIC) - t) * 1000
  { spans: result.entities.map { |e| [e.start_pos, e.end_pos] }, ms: ms }
end
File.write(output, JSON.generate(out))
