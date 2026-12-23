# frozen_string_literal: true

module Multivrs
  # Sends email.
  class Mail
    def initialize(link, url, key)
      @link = link
      @url = url
      @key = key
    end

    def inspect = "#<Multivrs::Mail>"

    # Returns its "id" and "status". An attachment is a `filename` with its
    # `content`, and a `contentType`.
    def send(from:, to:, subject:, html: nil, text: nil, cc: nil, bcc: nil, reply_to: nil, attachments: [], scheduled_at: nil)
      files = attachments.map do |one|
        one[:content] ? { **one, content: Base64.strict_encode64(one[:content]) } : one
      end
      body = { from:, to: Array(to), subject:, html:, text:, cc: cc && Array(cc), bcc: bcc && Array(bcc),
               replyTo: reply_to && Array(reply_to), attachments: files,
               scheduledAt: scheduled_at.respond_to?(:iso8601) ? scheduled_at.iso8601 : scheduled_at }.compact
      sent = @link.call("POST", "#{@url}/api/v1/mail/send", body:, headers: { "authorization" => "Bearer #{@key}" })
      sent["data"] || sent
    end
  end
end
