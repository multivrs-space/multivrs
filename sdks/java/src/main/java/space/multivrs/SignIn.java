package space.multivrs;

/** Send the browser to {@code url}. Keep the other two until the callback, in the session. */
public record SignIn(String url, String state, String codeVerifier) {
  /** What they see. Start from {@link #USUAL}. */
  public record Options(boolean signUp, boolean forceLogin, boolean silent, String provider, String language) {
    public static final Options USUAL = new Options(false, false, false, null, null);

    /** Open on making an account. */
    public Options withSignUp() {
      return new Options(true, forceLogin, silent, provider, language);
    }

    /** Ask again, even if they're signed in. */
    public Options withForceLogin() {
      return new Options(signUp, true, silent, provider, language);
    }

    /** Come straight back, signed in or not, without showing them anything. */
    public Options withSilent() {
      return new Options(signUp, forceLogin, true, provider, language);
    }

    /** Straight to this one, such as "google". */
    public Options withProvider(String provider) {
      return new Options(signUp, forceLogin, silent, provider, language);
    }

    public Options withLanguage(String language) {
      return new Options(signUp, forceLogin, silent, provider, language);
    }
  }
}
