# frozen_string_literal: true

require "base64"
require "digest"
require "openssl"
require "securerandom"

module Multivrs
  # What a token says. `claims["anything"]` reads the rest.
  class Claims
    attr_reader :to_h

    def initialize(claims) = @to_h = claims.freeze
    def [](name) = @to_h[name.to_s]
    def user_id = self["sub"]
    def session_id = self["sid"]

    # Where they're working now: "id", "slug", "role", "permissions" and "teams".
    def organization = self["org"]

    # Which of your own people it really is, while they're signed in as this user.
    def actor = self["act"]&.fetch("sub", nil)

    # Whether they may, by the organization they're working in. Without one, never.
    def allows?(role: nil, permission: nil, team: nil)
      org = organization
      return false unless org

      (role.nil? || org["role"] == role) &&
        (permission.nil? || Array(org["permissions"]).include?(permission)) &&
        (team.nil? || Array(org["teams"]).include?(team))
    end
  end

  # Send the browser to `url`. Keep `state` and `code_verifier` until the
  # callback, in a cookie only your server reads.
  SignIn = Struct.new(:url, :state, :code_verifier, keyword_init: true)
  # `expires_in` is in seconds.
  Tokens = Struct.new(:access_token, :refresh_token, :id_token, :expires_in, keyword_init: true)

  # Checks who is signed in, signs people in, and manages them.
  class Auth
    KEYS_LAST = 5 * 60
    # After an unknown key, wait this long before asking for them again.
    COOLDOWN = 10
    LEEWAY = 5

    attr_reader :users, :organizations, :sessions

    def initialize(link, issuer, client_id, secret_key)
      @link = link
      @issuer = issuer.chomp("/")
      @client_id = client_id
      @secret_key = secret_key
      @keys = {}
      @keys_at = -Float::INFINITY
      @mutex = Mutex.new
      @users = Users.new(self)
      @organizations = Organizations.new(self)
      @sessions = Sessions.new(self)
    end

    def inspect = "#<Multivrs::Auth #{@issuer}>"

    # Check an access token, with nothing sent anywhere. AuthError if it isn't valid.
    def verify(token)
      head, body, signature, *rest = token.to_s.split(".", -1)
      invalid("Malformed token.") if signature.nil? || rest.any?
      header, claims = [head, body].map { |part| JSON.parse(decode(part)) }
      raw = decode(signature)
      invalid("Malformed token.") unless header.is_a?(Hash) && claims.is_a?(Hash)
      unless header["alg"] == "ES256" && header["kid"].is_a?(String) && raw.bytesize == 64
        invalid("Unexpected token type.")
      end
      key = key(header["kid"]) || invalid("Token was signed with an unknown key.")
      numbers = [raw[0, 32], raw[32, 32]].map { |half| OpenSSL::ASN1::Integer(OpenSSL::BN.new(half, 2)) }
      der = OpenSSL::ASN1::Sequence(numbers).to_der
      invalid("Token signature does not match.") unless key.verify("SHA256", der, "#{head}.#{body}")
      check(claims)
      Claims.new(claims)
    rescue JSON::ParserError, ArgumentError
      invalid("Malformed token.")
    end

    # Who sent `Authorization: Bearer …`, or nil if nobody is signed in.
    def from_header(authorization)
      scheme, token = authorization.to_s.split(" ", 2)
      return unless scheme&.downcase == "bearer" && token

      verify(token.strip)
    rescue AuthError => e
      raise unless e.status == 401
    end

    # Where to send someone to sign in. `provider` goes straight to that one.
    def sign_in(redirect_uri, sign_up: false, provider: nil, force_login: false, silent: false,
                language: nil, scope: "openid email profile")
      state = SecureRandom.urlsafe_base64(24)
      verifier = SecureRandom.urlsafe_base64(48)
      query = {
        response_type: "code", client_id: @client_id, redirect_uri:, scope:, state:,
        code_challenge: Base64.urlsafe_encode64(Digest::SHA256.digest(verifier), padding: false),
        code_challenge_method: "S256", screen_hint: ("sign_up" if sign_up),
        prompt: (if silent then "none" elsif force_login then "login" end),
        provider:, ui_locales: language
      }.compact
      SignIn.new(url: "#{@issuer}/oauth/authorize?#{URI.encode_www_form(query)}", state:, code_verifier: verifier)
    end

    # Swap the code your callback got for tokens. Check `state` first.
    def exchange_code(code, code_verifier:, redirect_uri:)
      tokens(grant_type: "authorization_code", code:, code_verifier:, redirect_uri:)
    end

    # New tokens for a session that's still live. The old refresh token stops working.
    def refresh(refresh_token) = tokens(grant_type: "refresh_token", refresh_token:)

    # End the session everywhere.
    def sign_out(refresh_token)
      oauth("revoke", token: refresh_token)
      nil
    end

    # Their name, email and picture, read with their own token.
    def profile(access_token)
      @link.call("GET", "#{@issuer}/oauth/userinfo",
                 headers: { "authorization" => "Bearer #{access_token}" }, raise_as: AuthError)
    end

    # @api private
    def call(method, *path, query: nil, body: nil)
      raise AuthError.new("Set MULTIVRS_AUTH_SECRET_KEY to manage users", code: "config") unless @secret_key

      @link.call(method, "#{@issuer}/v1/#{path.map { |part| Link.escape(part) }.join("/")}",
                 query: query&.compact, body: body.is_a?(Hash) ? body.compact : body,
                 headers: { "authorization" => "Bearer #{@secret_key}" }, raise_as: AuthError)
    end

    private

    def invalid(message, code = "invalid_token") = raise(AuthError.new(message, status: 401, code:))
    def decode(part) = Base64.urlsafe_decode64(part)

    def check(claims)
      now = Time.now.to_i
      invalid("Token is from a different issuer.") unless claims["iss"] == @issuer
      invalid("Token is for a different app.") unless claims["aud"] == @client_id
      expires = claims["exp"]
      invalid("Token has expired.", "token_expired") unless expires.is_a?(Numeric) && expires + LEEWAY > now
      invalid("Token is not valid yet.") if claims["nbf"].is_a?(Numeric) && claims["nbf"] - LEEWAY > now
      invalid("Token has no subject.") unless claims["sub"].is_a?(String) && claims["sid"].is_a?(String)
    end

    def key(kid)
      @mutex.synchronize do
        age = Process.clock_gettime(Process::CLOCK_MONOTONIC) - @keys_at
        load_keys if age > KEYS_LAST || (!@keys.key?(kid) && age > COOLDOWN)
        @keys[kid]
      end
    end

    def load_keys
      body = @link.call("GET", "#{@issuer}/.well-known/jwks.json", raise_as: AuthError)
      usable = body.fetch("keys", []).select { |key| key["kid"] && key["kty"] == "EC" && key["crv"] == "P-256" }
      @keys = usable.to_h do |key|
        point = "\x04".b + decode(key["x"]) + decode(key["y"])
        kind = OpenSSL::ASN1::Sequence([OpenSSL::ASN1::ObjectId("id-ecPublicKey"), OpenSSL::ASN1::ObjectId("prime256v1")])
        [key["kid"], OpenSSL::PKey::EC.new(OpenSSL::ASN1::Sequence([kind, OpenSSL::ASN1::BitString(point)]).to_der)]
      end
      @keys_at = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    end

    def tokens(**form)
      body = oauth("token", **form)
      Tokens.new(**%w[access_token refresh_token id_token expires_in].to_h { |name| [name.to_sym, body[name]] })
    end

    def oauth(path, **form)
      headers = {}
      headers["authorization"] = "Basic #{Base64.strict_encode64("#{@client_id}:#{@secret_key}")}" if @secret_key
      @link.call("POST", "#{@issuer}/oauth/#{path}", form: { **form, client_id: @client_id }, headers:, raise_as: AuthError)
    end
  end

  class Users
    def initialize(auth) = @auth = auth

    # { "data" => […], "total" => n }
    def list(limit: nil, offset: nil, email: nil, external_id: nil)
      @auth.call("GET", "users", query: { limit:, offset:, email:, external_id: })
    end

    def get(id) = @auth.call("GET", "users", id)

    # Changes some of name, username, image_url, external_id, public_metadata,
    # private_metadata and unsafe_metadata. nil clears one.
    def update(id, **changes) = @auth.call("PATCH", "users", id, body: Exactly.new(changes))
    def delete(id) = @auth.call("DELETE", "users", id)
    def organizations(id) = @auth.call("GET", "users", id, "organizations")["data"]
    def sessions(id) = @auth.call("GET", "users", id, "sessions")["data"]

    # A link that signs them in, once. Anyone who opens it is in.
    def create_sign_in_token(id, expires_in_minutes: nil, return_to: nil)
      @auth.call("POST", "users", id, "sign-in-tokens", body: { expires_in_minutes:, return_to: })
    end

    # A link that signs one of your own people in as this user. `actor` is who.
    def act_as(id, actor:, session_minutes: nil, return_to: nil)
      @auth.call("POST", "users", id, "act-as", body: { actor:, session_minutes:, return_to: })
    end

    # Bring people over from another service, with their passwords. Any number.
    def import(people)
      all = { "created" => [], "skipped" => [] }
      people.each_slice(100).with_index do |some, slice|
        done = @auth.call("POST", "users", "import", body: { users: some })
        all.each_key do |part|
          all[part].concat(done[part].map { |one| one.merge("index" => one["index"] + (slice * 100)) })
        end
      end
      all
    end
  end

  # JSON that keeps its nils.
  Exactly = Struct.new(:value) do
    def to_json(...) = value.to_json(...)
  end
  private_constant :Exactly

  # An `organization` is its id or its slug.
  class Organizations
    def initialize(auth) = @auth = auth

    def list(limit: nil, offset: nil) = call("GET", query: { limit:, offset: })
    def get(organization) = call("GET", organization)

    # `created_by` is the id of the user to make its first admin.
    def create(name:, **details) = call("POST", body: { name:, **details })
    def update(organization, **changes) = call("PATCH", organization, body: Exactly.new(changes))
    def delete(organization) = call("DELETE", organization)

    def members(organization, limit: nil, offset: nil) = call("GET", organization, "members", query: { limit:, offset: })
    def add_member(organization, user_id, role: nil) = call("POST", organization, "members", body: { user_id:, role: })
    def set_role(organization, user_id, role) = call("PATCH", organization, "members", user_id, body: { role: })
    def remove_member(organization, user_id) = call("DELETE", organization, "members", user_id)

    def invitations(organization) = call("GET", organization, "invitations")["data"]

    # Email people a link to join. "skipped" says who it left out, and why.
    def invite(organization, emails, role: nil)
      call("POST", organization, "invitations", body: { emails: Array(emails), role: })
    end

    def revoke_invitation(organization, id) = call("DELETE", organization, "invitations", id)

    def domains(organization) = call("GET", organization, "domains")["data"]

    # Its "record" is what they add to their DNS before `verify_domain`.
    def add_domain(organization, domain, mode: nil, role: nil)
      call("POST", organization, "domains", body: { domain:, mode:, role: })
    end

    def update_domain(organization, id, **changes) = call("PATCH", organization, "domains", id, body: changes)

    # Look for its DNS record. AuthError until it's there.
    def verify_domain(organization, id) = call("POST", organization, "domains", id, "verify")
    def remove_domain(organization, id) = call("DELETE", organization, "domains", id)

    def teams(organization) = call("GET", organization, "teams")["data"]

    # `slug` is what tokens call it, and never changes.
    def create_team(organization, name, slug: nil) = call("POST", organization, "teams", body: { name:, slug: })
    def rename_team(organization, id, name) = call("PATCH", organization, "teams", id, body: { name: })
    def delete_team(organization, id) = call("DELETE", organization, "teams", id)
    def add_to_team(organization, id, user_id) = call("PUT", organization, "teams", id, "members", user_id)
    def remove_from_team(organization, id, user_id) = call("DELETE", organization, "teams", id, "members", user_id)

    private

    def call(method, *path, **more) = @auth.call(method, "organizations", *path, **more)
  end

  class Sessions
    def initialize(auth) = @auth = auth

    # Is it still live? For when a minute-old token isn't fresh enough.
    def get(id) = @auth.call("GET", "sessions", id)
    def revoke(id) = @auth.call("POST", "sessions", id, "revoke")
  end
end
