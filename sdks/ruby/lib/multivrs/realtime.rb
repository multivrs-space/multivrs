# frozen_string_literal: true

module Multivrs
  # Sends to people's browsers as it happens.
  class Realtime
    def initialize(link, url, key)
      @link = link
      @url = url
      @key = key
      @mutex = Mutex.new
    end

    def inspect = "#<Multivrs::Realtime>"

    # A pass to some channels for one person. Check who they are first, then
    # give it to the browser as it is. "room:*" is every one starting "room:".
    def create_pass(user: nil, listen: [], send: [], expires_in: nil)
      @link.call("POST", "#{@url}/api/v1/realtime/token",
                 body: { user:, listen:, send:, expiresIn: expires_in }.compact,
                 headers: { "authorization" => "Bearer #{@key}" })
    end

    # Send to a channel. Returns how many connections got it.
    def publish(channel, event, data = nil) = publish_many([{ channel:, event:, data: }])

    # Up to 100 at once, each a `channel`, `event` and `data`.
    def publish_many(messages)
      pass = own_pass
      @link.call("POST", "#{pass["url"].sub(/\Aws/, "http")}/publish", body: { messages: },
                         headers: { "authorization" => "Bearer #{pass["token"]}" })["delivered"]
    end

    private

    def own_pass
      @mutex.synchronize do
        next @own if @own && Time.iso8601(@own["expiresAt"]) - Time.now > 60

        @own = create_pass(send: ["*"])
      end
    end
  end
end
