# frozen_string_literal: true

require "json"
require "net/http"
require "uri"

require_relative "multivrs/link"
require_relative "multivrs/auth"
require_relative "multivrs/data"
require_relative "multivrs/storage"
require_relative "multivrs/realtime"
require_relative "multivrs/mail"
require_relative "multivrs/webhooks"
require_relative "multivrs/rack"

# Multivrs for Ruby.
#
#   multivrs = Multivrs.new # reads the MULTIVRS_… variables
#   orders = multivrs.data.table("orders").where("status", "eq", "paid").rows
module Multivrs
  # Something Multivrs refused, or couldn't do.
  class Error < StandardError
    # `code` is such as "forbidden", "conflict" or "not_found". `data` is what
    # your function's own error came with.
    attr_reader :status, :code, :data

    def initialize(message, status: 0, code: "unknown", data: nil)
      super(message)
      @status = status
      @code = code
      @data = data
    end
  end

  # A token that isn't valid, or a request Auth refused.
  class AuthError < Error; end

  # A request your database refused, or an error from one of your functions.
  class DataError < Error; end

  def self.new(**settings) = Client.new(**settings)

  # Every product. Each reads its own settings, when it's first used. Make one
  # and share it: it's safe for many threads.
  class Client
    SETTINGS = {
      auth_issuer: "MULTIVRS_AUTH_ISSUER",
      auth_client_id: "MULTIVRS_AUTH_CLIENT_ID",
      auth_secret_key: "MULTIVRS_AUTH_SECRET_KEY",
      database_url: "MULTIVRS_DATABASE_API_URL",
      database_key: "MULTIVRS_DATABASE_SECRET_KEY",
      project_key: "MULTIVRS_PROJECT_KEY",
      api_key: "MULTIVRS_API_KEY",
      api_url: "MULTIVRS_API_URL"
    }.freeze

    def initialize(**settings)
      unknown = settings.keys - SETTINGS.keys
      raise ArgumentError, "Multivrs has no setting #{unknown.join(", ")}" if unknown.any?

      @settings = settings
      @link = Link.new
      @mutex = Mutex.new
      @made = {}
    end

    def auth = once(:auth) { Auth.new(@link, need(:auth_issuer), need(:auth_client_id), get(:auth_secret_key)) }
    def data = once(:data) { Data.new(@link, need(:database_url), need(:database_key)) }
    def storage = once(:storage) { Storage.new(@link, api, need(:project_key)) }
    def realtime = once(:realtime) { Realtime.new(@link, api, need(:project_key)) }
    def mail = once(:mail) { Mail.new(@link, api, need(:api_key)) }

    # Never shows a key, in an error page or a log.
    def inspect = "#<Multivrs::Client>"

    private

    def once(name) = @mutex.synchronize { @made[name] ||= yield }

    def get(name)
      value = @settings[name] || ENV.fetch(SETTINGS[name], nil)
      value unless value.to_s.empty?
    end

    def need(name)
      get(name) || raise(Error.new("Set #{SETTINGS[name]}, or pass #{name} to Multivrs.new", code: "config"))
    end

    def api = (get(:api_url) || "https://multivrs.space").chomp("/")
  end
end
