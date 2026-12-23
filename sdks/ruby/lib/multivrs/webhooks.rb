# frozen_string_literal: true

module Multivrs
  # An older request could be someone sending it again.
  TOLERANCE = 5 * 60
  private_constant :TOLERANCE

  class << self
    # The event in a webhook, checked: its "id", "type", "timestamp" and "data".
    # `body` is the request's own text. The id is the same on every try, so you
    # can skip one you already handled. Also for what Auth asks before someone
    # signs up or in: answer { allow: true } within 5 seconds.
    #
    #   event = Multivrs.verify_webhook(request.headers, request.raw_post, ENV["WEBHOOK_SECRET"])
    def verify_webhook(headers, body, secret)
      id = check_signature(headers, body, secret)
      JSON.parse(body).merge("id" => id)
    end
    alias verify_hook verify_webhook

    # Log entries that log export sent, oldest first.
    def verify_logs(headers, body, secret)
      check_signature(headers, body, secret)
      JSON.parse(body)
    end

    private

    def check_signature(headers, body, secret)
      wrong = ->(message) { raise AuthError.new(message, status: 400, code: "invalid_webhook") }
      id, at, signatures = %w[id timestamp signature].map { |name| header(headers, "webhook-#{name}") }
      wrong.call("This request isn't a signed webhook") if [id, at, signatures].any? { |one| one.to_s.empty? }
      unless at.match?(/\A\d+\z/) && (Time.now.to_i - at.to_i).abs <= TOLERANCE
        wrong.call("This webhook is too old, or this server's clock is wrong")
      end
      key = begin
        Base64.strict_decode64(secret.strip.delete_prefix("whsec_"))
      rescue ArgumentError
        ""
      end
      raise AuthError.new("The webhook's signing secret isn't valid", code: "config") if key.empty?

      made = OpenSSL::HMAC.digest("SHA256", key, "#{id}.#{at}.#{body}")
      ours = "v1,#{Base64.strict_encode64(made)}"
      # Several while a secret is being replaced; any one will do.
      return id if signatures.split.any? { |one| OpenSSL.secure_compare(ours, one) }

      wrong.call("The webhook's signature doesn't match its secret")
    end

    # Rails, Rack and plain hashes each write names their own way.
    def header(headers, name)
      names = [name, name.split("-").map(&:capitalize).join("-"), "HTTP_#{name.upcase.tr("-", "_")}"]
      names.each { |one| headers[one] and return headers[one] }
      nil
    end
  end
end
