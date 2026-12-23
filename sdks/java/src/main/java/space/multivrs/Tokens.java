package space.multivrs;

import com.fasterxml.jackson.annotation.JsonProperty;

/** @param expiresIn seconds */
public record Tokens(
    @JsonProperty("access_token") String accessToken,
    @JsonProperty("refresh_token") String refreshToken,
    @JsonProperty("id_token") String idToken,
    @JsonProperty("expires_in") long expiresIn) {
  /** Without the tokens, so none ends up in a log. */
  @Override
  public String toString() {
    return "Tokens[expiresIn=" + expiresIn + "]";
  }
}
