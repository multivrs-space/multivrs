package space.multivrs;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.time.Duration;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Checks who is signed in, signs people in, and manages them. */
public final class Auth {
  private static final Base64.Encoder ENCODE = Base64.getUrlEncoder().withoutPadding();
  private static final Base64.Decoder DECODE = Base64.getUrlDecoder();
  private static final SecureRandom RANDOM = new SecureRandom();
  private static final long KEYS_LAST = Duration.ofMinutes(5).toNanos();

  /** After an unknown key, wait this long before asking for them again. */
  private static final long COOLDOWN = Duration.ofSeconds(10).toNanos();

  private static final double LEEWAY = 5;

  private final Link link;
  private final String issuer;
  private final String clientId;
  private final String secretKey;
  private final Users users = new Users(this);
  private final Organizations organizations = new Organizations(this);
  private Map<String, PublicKey> keys;
  private long keysAt;

  Auth(Link link, String issuer, String clientId, String secretKey) {
    this.link = link;
    this.issuer = Link.trimSlash(issuer);
    this.clientId = clientId;
    this.secretKey = secretKey;
  }

  public Users users() {
    return users;
  }

  public Organizations organizations() {
    return organizations;
  }

  /** Check an access token, with nothing sent anywhere. Throws if it isn't valid. */
  public Claims verify(String token) {
    var parts = token.split("\\.", -1);
    if (parts.length != 3) {
      throw wrong("Malformed token.");
    }
    JsonNode header;
    JsonNode claims;
    byte[] signature;
    try {
      header = Link.JSON.readTree(DECODE.decode(parts[0]));
      claims = Link.JSON.readTree(DECODE.decode(parts[1]));
      signature = DECODE.decode(parts[2]);
    } catch (IllegalArgumentException | IOException error) {
      throw wrong("Malformed token.");
    }
    var kid = header.path("kid");
    if (!header.path("alg").asText().equals("ES256") || !kid.isTextual() || signature.length != 64) {
      throw wrong("Unexpected token type.");
    }
    var key = key(kid.asText());
    if (key == null) {
      throw wrong("Token was signed with an unknown key.");
    }
    if (!signed(key, parts[0] + "." + parts[1], signature)) {
      throw wrong("Token signature does not match.");
    }
    var now = System.currentTimeMillis() / 1000.0;
    if (!claims.path("iss").asText().equals(issuer)) {
      throw wrong("Token is from a different issuer.");
    }
    if (!claims.path("aud").asText().equals(clientId)) {
      throw wrong("Token is for a different app.");
    }
    if (claims.path("exp").asDouble(0) + LEEWAY <= now) {
      throw new MultivrsException(401, "token_expired", "Token has expired.");
    }
    if (claims.path("nbf").asDouble(0) - LEEWAY > now) {
      throw wrong("Token is not valid yet.");
    }
    if (!claims.path("sub").isTextual() || !claims.path("sid").isTextual()) {
      throw wrong("Token has no subject.");
    }
    return Claims.from(claims);
  }

  /** Who sent {@code Authorization: Bearer …}. Empty if nobody is signed in. */
  public Optional<Claims> fromHeader(String authorization) {
    if (authorization == null || !authorization.regionMatches(true, 0, "bearer ", 0, 7)) {
      return Optional.empty();
    }
    try {
      return Optional.of(verify(authorization.substring(7).strip()));
    } catch (MultivrsException error) {
      if (error.status() == 401) {
        return Optional.empty();
      }
      throw error;
    }
  }

  private static MultivrsException wrong(String message) {
    return new MultivrsException(401, "invalid_token", message);
  }

  private static boolean signed(PublicKey key, String text, byte[] signature) {
    try {
      var check = Signature.getInstance("SHA256withECDSAinP1363Format");
      check.initVerify(key);
      check.update(text.getBytes(StandardCharsets.US_ASCII));
      return check.verify(signature);
    } catch (GeneralSecurityException error) {
      return false;
    }
  }

  private synchronized PublicKey key(String kid) {
    var age = System.nanoTime() - keysAt;
    if (keys != null && age < KEYS_LAST && (keys.containsKey(kid) || age < COOLDOWN)) {
      return keys.get(kid);
    }
    var found = new HashMap<String, PublicKey>();
    for (var key : link.json("GET", issuer + "/.well-known/jwks.json", Map.of(), null).path("keys")) {
      if (key.path("crv").asText().equals("P-256") && key.path("kid").isTextual()) {
        try {
          found.put(key.get("kid").asText(), read(key));
        } catch (GeneralSecurityException | IllegalArgumentException unreadable) {
          // A kind we don't know yet. The others still count.
        }
      }
    }
    keys = found;
    keysAt = System.nanoTime();
    return keys.get(kid);
  }

  private static PublicKey read(JsonNode key) throws GeneralSecurityException {
    var curve = AlgorithmParameters.getInstance("EC");
    curve.init(new ECGenParameterSpec("secp256r1"));
    var x = new BigInteger(1, DECODE.decode(key.path("x").asText()));
    var y = new BigInteger(1, DECODE.decode(key.path("y").asText()));
    var spec = new ECPublicKeySpec(new ECPoint(x, y), curve.getParameterSpec(ECParameterSpec.class));
    return KeyFactory.getInstance("EC").generatePublic(spec);
  }

  /** Where to send someone to sign in. They come back to {@code redirectUri}. */
  public SignIn signIn(String redirectUri) {
    return signIn(redirectUri, SignIn.Options.USUAL);
  }

  public SignIn signIn(String redirectUri, SignIn.Options options) {
    var state = random(24);
    var verifier = random(48);
    var prompt = options.silent() ? "none" : options.forceLogin() ? "login" : null;
    var query =
        Link.given(
            "response_type", "code",
            "client_id", clientId,
            "redirect_uri", redirectUri,
            "scope", "openid email profile",
            "state", state,
            "code_challenge", ENCODE.encodeToString(sha256(verifier)),
            "code_challenge_method", "S256",
            "screen_hint", options.signUp() ? "sign_up" : null,
            "prompt", prompt,
            "provider", options.provider(),
            "ui_locales", options.language());
    return new SignIn(issuer + "/oauth/authorize?" + Link.query(List.copyOf(query.entrySet())), state, verifier);
  }

  private static String random(int size) {
    var bytes = new byte[size];
    RANDOM.nextBytes(bytes);
    return ENCODE.encodeToString(bytes);
  }

  private static byte[] sha256(String text) {
    try {
      return MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.US_ASCII));
    } catch (GeneralSecurityException error) {
      throw new IllegalStateException(error);
    }
  }

  /** Swap the code your callback got for tokens. Check {@code state} first. */
  public Tokens exchangeCode(String code, String codeVerifier, String redirectUri) {
    return Link.as(
        oauth(
            "token",
            Map.of(
                "grant_type", "authorization_code",
                "code", code,
                "code_verifier", codeVerifier,
                "redirect_uri", redirectUri)),
        Tokens.class);
  }

  /** New tokens for a session that's still live. The old refresh token stops working. */
  public Tokens refresh(String refreshToken) {
    return Link.as(oauth("token", Map.of("grant_type", "refresh_token", "refresh_token", refreshToken)), Tokens.class);
  }

  /** End the session everywhere. */
  public void signOut(String refreshToken) {
    oauth("revoke", Map.of("token", refreshToken));
  }

  /** Their name, email and picture, read with their own token. */
  public JsonNode profile(String accessToken) {
    return link.json("GET", issuer + "/oauth/userinfo", Link.bearer(accessToken), null);
  }

  /** Is this session still live? For when a minute-old token isn't fresh enough. */
  public JsonNode session(String id) {
    return call("GET", Map.of(), null, "sessions", id);
  }

  public void revokeSession(String id) {
    call("POST", Map.of(), null, "sessions", id, "revoke");
  }

  private JsonNode oauth(String path, Map<String, String> form) {
    var all = new LinkedHashMap<>(form);
    all.put("client_id", clientId);
    var headers = new HashMap<String, String>();
    if (secretKey != null) {
      var pair = (clientId + ":" + secretKey).getBytes(StandardCharsets.UTF_8);
      headers.put("authorization", "Basic " + Base64.getEncoder().encodeToString(pair));
    }
    return link.form(issuer + "/oauth/" + path, headers, all);
  }

  JsonNode call(String method, Map<String, ?> query, Object body, String... path) {
    if (secretKey == null) {
      throw new MultivrsException(0, "config", "Set MULTIVRS_AUTH_SECRET_KEY to manage users");
    }
    var url = issuer + "/v1/" + Link.path(path) + (query.isEmpty() ? "" : "?" + Link.query(List.copyOf(query.entrySet())));
    return link.json(method, url, Link.bearer(secretKey), body);
  }
}
