<?php

declare(strict_types=1);

namespace Multivrs;

/** Checks who is signed in, signs people in, and manages them. */
final class Auth
{
    private const KEYS_LAST = 300;
    /** After an unknown key, wait this long before asking for them again. */
    private const COOLDOWN = 10;
    private const LEEWAY = 5;

    public readonly Users $users;
    public readonly Organizations $organizations;
    public readonly Sessions $sessions;
    private string $issuer;

    public function __construct(
        private Link $link,
        private Cache $cache,
        string $issuer,
        private string $clientId,
        #[\SensitiveParameter] private ?string $secretKey,
    ) {
        $this->issuer = rtrim($issuer, '/');
        $this->users = new Users($this);
        $this->organizations = new Organizations($this);
        $this->sessions = new Sessions($this);
    }

    public function __debugInfo(): array
    {
        return ['issuer' => $this->issuer];
    }

    /** Check an access token, with nothing sent anywhere. Throws if it isn't valid. */
    public function verify(#[\SensitiveParameter] string $token): Claims
    {
        $wrong = fn(string $message, string $code = 'invalid_token') => new MultivrsException($message, 401, $code);
        $parts = explode('.', $token);
        $raw = array_map(Link::fromBase64Url(...), $parts);
        if (count($parts) !== 3 || in_array(null, $raw, true)) {
            throw $wrong('Malformed token.');
        }
        [$header, $claims] = [json_decode($raw[0], true), json_decode($raw[1], true)];
        if (!is_array($header) || !is_array($claims)) {
            throw $wrong('Malformed token.');
        }
        if (($header['alg'] ?? null) !== 'ES256' || !is_string($header['kid'] ?? null) || strlen($raw[2]) !== 64) {
            throw $wrong('Unexpected token type.');
        }
        $key = $this->key($header['kid']) ?? throw $wrong('Token was signed with an unknown key.');
        if (openssl_verify("$parts[0].$parts[1]", self::der($raw[2]), $key, OPENSSL_ALGO_SHA256) !== 1) {
            throw $wrong('Token signature does not match.');
        }
        $now = time();
        $number = fn(string $name) => is_int($claims[$name] ?? null) || is_float($claims[$name] ?? null);
        match (true) {
            ($claims['iss'] ?? null) !== $this->issuer => throw $wrong('Token is from a different issuer.'),
            ($claims['aud'] ?? null) !== $this->clientId => throw $wrong('Token is for a different app.'),
            !$number('exp') || $claims['exp'] + self::LEEWAY <= $now => throw $wrong('Token has expired.', 'token_expired'),
            $number('nbf') && $claims['nbf'] - self::LEEWAY > $now => throw $wrong('Token is not valid yet.'),
            !is_string($claims['sub'] ?? null) || !is_string($claims['sid'] ?? null) => throw $wrong('Token has no subject.'),
            default => null,
        };
        return new Claims($claims);
    }

    /** Who sent `Authorization: Bearer …`, or null if nobody is signed in. */
    public function fromHeader(#[\SensitiveParameter] ?string $authorization): ?Claims
    {
        if (!preg_match('/^bearer\s+(\S+)$/i', trim($authorization ?? ''), $found)) {
            return null;
        }
        try {
            return $this->verify($found[1]);
        } catch (MultivrsException $error) {
            return $error->status === 401 ? null : throw $error;
        }
    }

    /** Where to send someone to sign in. `provider` goes straight to that one. */
    public function signIn(
        string $redirectUri,
        bool $signUp = false,
        ?string $provider = null,
        bool $forceLogin = false,
        bool $silent = false,
        ?string $language = null,
        string $scope = 'openid email profile',
    ): SignIn {
        [$state, $verifier] = [Link::base64Url(random_bytes(24)), Link::base64Url(random_bytes(48))];
        $query = http_build_query(Link::given([
            'response_type' => 'code',
            'client_id' => $this->clientId,
            'redirect_uri' => $redirectUri,
            'scope' => $scope,
            'state' => $state,
            'code_challenge' => Link::base64Url(hash('sha256', $verifier, true)),
            'code_challenge_method' => 'S256',
            'screen_hint' => $signUp ? 'sign_up' : null,
            'prompt' => $silent ? 'none' : ($forceLogin ? 'login' : null),
            'provider' => $provider,
            'ui_locales' => $language,
        ]));
        return new SignIn("$this->issuer/oauth/authorize?$query", $state, $verifier);
    }

    /** Swap the code your callback got for tokens. Check `state` first. */
    public function exchangeCode(string $code, string $codeVerifier, string $redirectUri): Tokens
    {
        return $this->tokens([
            'grant_type' => 'authorization_code',
            'code' => $code,
            'code_verifier' => $codeVerifier,
            'redirect_uri' => $redirectUri,
        ]);
    }

    /** New tokens for a session that's still live. The old refresh token stops working. */
    public function refresh(#[\SensitiveParameter] string $refreshToken): Tokens
    {
        return $this->tokens(['grant_type' => 'refresh_token', 'refresh_token' => $refreshToken]);
    }

    /** End the session everywhere. */
    public function signOut(#[\SensitiveParameter] string $refreshToken): void
    {
        $this->oauth('revoke', ['token' => $refreshToken]);
    }

    /** Their name, email and picture, read with their own token. */
    public function profile(#[\SensitiveParameter] string $accessToken): array
    {
        return $this->link->call('GET', "$this->issuer/oauth/userinfo", ['authorization' => "Bearer $accessToken"]);
    }

    /**
     * @internal
     * @param list<string> $path
     */
    public function call(string $method, array $path, array $query = [], ?array $body = null): mixed
    {
        if ($this->secretKey === null) {
            throw new MultivrsException('Set MULTIVRS_AUTH_SECRET_KEY to manage users', errorCode: 'config');
        }
        return $this->link->call(
            $method,
            "$this->issuer/v1/" . implode('/', array_map(rawurlencode(...), $path)),
            ['authorization' => "Bearer $this->secretKey"],
            Link::given($query),
            $body,
        );
    }

    private function key(string $kid): ?string
    {
        $name = "keys:$this->issuer";
        $kept = json_decode($this->cache->get($name) ?? 'null', true);
        if (is_array($kept) && (isset($kept['keys'][$kid]) || time() - $kept['at'] < self::COOLDOWN)) {
            return $kept['keys'][$kid] ?? null;
        }
        $keys = [];
        foreach ($this->link->call('GET', "$this->issuer/.well-known/jwks.json")['keys'] ?? [] as $key) {
            [$x, $y] = [Link::fromBase64Url($key['x'] ?? ''), Link::fromBase64Url($key['y'] ?? '')];
            if (isset($key['kid']) && ($key['crv'] ?? null) === 'P-256' && strlen($x ?? '') === 32 && strlen($y ?? '') === 32) {
                // What every P-256 key begins with, then the key itself.
                $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . "\x04$x$y";
                $keys[$key['kid']] = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
            }
        }
        $this->cache->set($name, json_encode(['at' => time(), 'keys' => $keys]), self::KEYS_LAST);
        return $keys[$kid] ?? null;
    }

    /** The signature the way OpenSSL reads one. */
    private static function der(string $raw): string
    {
        $numbers = '';
        foreach (str_split($raw, 32) as $half) {
            $number = ltrim($half, "\0");
            // One that starts with a high bit would be below zero.
            $number = $number === '' || ord($number[0]) > 0x7F ? "\0$number" : $number;
            $numbers .= "\x02" . chr(strlen($number)) . $number;
        }
        return "\x30" . chr(strlen($numbers)) . $numbers;
    }

    private function tokens(array $form): Tokens
    {
        $body = $this->oauth('token', $form);
        return new Tokens($body['access_token'], $body['refresh_token'] ?? null, $body['id_token'] ?? null, $body['expires_in']);
    }

    private function oauth(string $path, array $form): mixed
    {
        $headers = $this->secretKey === null
            ? []
            : ['authorization' => 'Basic ' . base64_encode("$this->clientId:$this->secretKey")];
        return $this->link->call('POST', "$this->issuer/oauth/$path", $headers, form: $form + ['client_id' => $this->clientId]);
    }
}
