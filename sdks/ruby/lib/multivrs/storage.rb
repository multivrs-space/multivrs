# frozen_string_literal: true

module Multivrs
  # Your project's files.
  class Storage
    def initialize(link, url, key)
      @link = link
      @url = "#{url}/api/v1/storage/files"
      @key = key
    end

    def inspect = "#<Multivrs::Storage>"

    # { "files" => […], "cursor" => … }. The cursor is nil at the end.
    def list(prefix: nil, cursor: nil, limit: nil) = call("GET", query: { prefix:, cursor:, limit: })

    # Save a file. Public ones open for anyone with the address.
    def put(pathname, content, content_type: nil, visibility: "public", overwrite: false)
      content = content.read if content.respond_to?(:read)
      prepared = call("POST", body: {
        pathname:, size: content.bytesize, contentType: content_type, visibility:, overwrite:
      })
      @link.transmit("PUT", prepared["uploadUrl"], prepared["headers"], content)
      call("POST", "/complete", body: { pathname: })
    end

    # An address for a file. A private one's stops working after `expires_in` seconds.
    def url(pathname, expires_in: nil) = call("POST", "/url", body: { pathname:, expiresIn: expires_in })["url"]

    # Delete files. Returns how many there were.
    def delete(*pathnames)
      pathnames.empty? ? 0 : call("DELETE", body: { pathnames: })["deleted"]
    end

    # Answer uploads from the browser. Give it the JSON your route got, and send
    # back what it returns, as JSON. The block gets "pathname", "contentType" and
    # "size", and returns where it goes; raise to refuse. Never trust the path
    # the browser asked for.
    #
    #   handle_upload(params) { |asked| { pathname: "avatars/#{user.id}.png", overwrite: true } }
    def handle_upload(body)
      if (ticket = body["ticket"])
        pathname = ticket_allows(ticket.to_s)
        raise Error.new("That upload ran out", status: 403, code: "forbidden") unless pathname

        return call("POST", "/complete", body: { pathname: })
      end
      asked = { "pathname" => body["pathname"].to_s, "size" => body["size"].to_i,
                "contentType" => body["contentType"] || "application/octet-stream" }
      allowed = yield(asked).transform_keys(&:to_sym)
      prepared = call("POST", body: { **allowed, size: asked["size"], contentType: asked["contentType"] })
      { "headers" => prepared["headers"], "uploadUrl" => prepared["uploadUrl"],
        "ticket" => ticket(allowed[:pathname], prepared["expiresIn"] * 2) }
    end

    private

    def call(method, path = "", query: nil, body: nil)
      @link.call(method, @url + path, query: query&.compact, body: body&.compact,
                                      headers: { "authorization" => "Bearer #{@key}" })
    end

    def sign(body)
      Base64.urlsafe_encode64(OpenSSL::HMAC.digest("SHA256", "upload-ticket:#{@key}", body), padding: false)
    end

    # Lets a browser finish the one upload it was allowed to start.
    def ticket(pathname, seconds)
      text = JSON.generate(expires: ((Time.now.to_f + seconds) * 1000).to_i, pathname:)
      body = Base64.urlsafe_encode64(text, padding: false)
      "#{body}.#{sign(body)}"
    end

    def ticket_allows(ticket)
      body, signature = ticket.split(".", 2)
      return unless signature && OpenSSL.secure_compare(sign(body), signature)

      says = JSON.parse(Base64.urlsafe_decode64(body))
      says["pathname"] if says["expires"] > Time.now.to_f * 1000
    end
  end
end
