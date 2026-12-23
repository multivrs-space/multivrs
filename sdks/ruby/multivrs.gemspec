# frozen_string_literal: true

Gem::Specification.new do |gem|
  gem.name = "multivrs"
  gem.version = "0.1.0"
  gem.summary = "Multivrs for Ruby: Auth, Database, Storage, Realtime and Mail"
  gem.homepage = "https://multivrs.space/docs/ruby"
  gem.authors = ["Multivrs"]
  gem.license = "MIT"
  gem.files = Dir["lib/**/*.rb"] + ["README.md"]
  gem.required_ruby_version = ">= 3.1"
  gem.add_dependency "base64", ">= 0.2"
end
