# frozen_string_literal: true

module Multivrs
  # Requests, over connections that stay open for the next one.
  class Link
    KEEP = 30
    MOST_IDLE = 16

    def initialize
      @idle = Hash.new { |all, place| all[place] = [] }
      @mutex = Mutex.new
    end

    def self.escape(text) = URI.encode_www_form_component(text.to_s).gsub("+", "%20")

    def call(method, url, query: nil, headers: {}, body: nil, form: nil, raise_as: Error)
      headers = { "accept" => "application/json", **headers }
      if form
        body = URI.encode_www_form(form)
        headers["content-type"] = "application/x-www-form-urlencoded"
      elsif !body.nil?
        body = JSON.generate(body)
        headers["content-type"] = "application/json"
      end
      url += "?#{URI.encode_www_form(query)}" if query && !query.empty?
      transmit(method, url, headers, body, raise_as)
    end

    def transmit(method, url, headers, body, raise_as = Error)
      uri = URI(url)
      request = Net::HTTP.const_get(method.capitalize).new(uri, headers)
      request.body = body if body
      response = with(uri) { |http| http.request(request) }
      answer(response, raise_as)
    end

    private

    def with(uri)
      place = [uri.host, uri.port, uri.scheme]
      http, last = @mutex.synchronize { @idle[place].pop }
      if http.nil? || Process.clock_gettime(Process::CLOCK_MONOTONIC) - last > KEEP
        http = Net::HTTP.new(uri.host, uri.port)
        http.use_ssl = uri.scheme == "https"
        http.open_timeout = 10
        http.read_timeout = 30
        http.keep_alive_timeout = KEEP
        http.start
      end
      done = yield http
      @mutex.synchronize do
        now = Process.clock_gettime(Process::CLOCK_MONOTONIC)
        @idle[place] << [http, now] if @idle[place].size < MOST_IDLE
      end
      done
    end

    def answer(response, raise_as)
      status = response.code.to_i
      body = begin
        JSON.parse(response.body) unless response.body.to_s.empty?
      rescue JSON::ParserError
        nil
      end
      return body if status.between?(200, 299)

      body = {} unless body.is_a?(Hash)
      error = body["error"]
      raise raise_as.new(body["error_description"] || error, status:, code: error) if error.is_a?(String)

      error ||= {}
      detail = error["details"].is_a?(Array) ? error["details"].first : nil
      message = (detail["message"] if detail.is_a?(Hash)) || error["message"] || "Multivrs answered #{status}"
      raise raise_as.new(message, status:, code: error["code"] || "unknown", data: error["data"])
    end
  end
  private_constant :Link
end
