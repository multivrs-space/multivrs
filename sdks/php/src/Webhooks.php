<?php

declare(strict_types=1);

namespace Multivrs;

/** Webhooks from Multivrs, checked before you trust them. */
final class Webhooks
{
    /** An older request could be someone sending it again. */
    private const TOLERANCE = 300;

    /**
     * The event: its id, type, timestamp and data. The id is the same on every try, so you can
     * skip one you already handled. Also for what Auth asks before someone signs up or in.
     *
     * @param array<string, string|list<string>> $headers Such as `getallheaders()`.
     * @param string $body The request's own text, such as `file_get_contents('php://input')`.
     */
    public static function verify(array $headers, string $body, #[\SensitiveParameter] string $secret): array
    {
        $id = self::check($headers, $body, $secret);
        return ['id' => $id] + json_decode($body, true, flags: JSON_THROW_ON_ERROR);
    }

    /** Log entries that log export sent, oldest first. */
    public static function verifyLogs(array $headers, string $body, #[\SensitiveParameter] string $secret): array
    {
        self::check($headers, $body, $secret);
        return json_decode($body, true, flags: JSON_THROW_ON_ERROR);
    }

    private static function check(array $headers, string $body, #[\SensitiveParameter] string $secret): string
    {
        $wrong = fn(string $message) => new MultivrsException($message, 400, 'invalid_webhook');
        $lower = array_change_key_case($headers);
        [$id, $at, $signatures] = array_map(
            fn($name) => (string) (((array) ($lower["webhook-$name"] ?? ''))[0] ?? ''),
            ['id', 'timestamp', 'signature'],
        );
        if ($id === '' || $at === '' || $signatures === '') {
            throw $wrong("This request isn't a signed webhook");
        }
        if (!ctype_digit($at) || abs(time() - (int) $at) > self::TOLERANCE) {
            throw $wrong("This webhook is too old, or this server's clock is wrong");
        }
        $key = base64_decode(preg_replace('/^whsec_/', '', trim($secret)), true);
        if (!$key) {
            throw new MultivrsException("The webhook's signing secret isn't valid", errorCode: 'config');
        }
        $ours = 'v1,' . base64_encode(hash_hmac('sha256', "$id.$at.$body", $key, true));
        // Several while a secret is being replaced; any one will do.
        foreach (explode(' ', $signatures) as $one) {
            if (hash_equals($ours, $one)) {
                return $id;
            }
        }
        throw $wrong("The webhook's signature doesn't match its secret");
    }
}
