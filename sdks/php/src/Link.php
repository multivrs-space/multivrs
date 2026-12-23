<?php

declare(strict_types=1);

namespace Multivrs;

/** @internal Requests, on a connection that stays open for the next one. */
final class Link
{
    private ?\CurlHandle $curl = null;

    /**
     * @param array<string, mixed> $query
     * @param array<string, string> $headers
     */
    public function call(
        string $method,
        string $url,
        array $headers = [],
        array|string $query = [],
        mixed $body = null,
        ?array $form = null,
    ): mixed {
        $text = null;
        if ($form !== null) {
            $text = http_build_query($form);
            $headers['content-type'] = 'application/x-www-form-urlencoded';
        } elseif ($body !== null) {
            $text = json_encode($body, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
            $headers['content-type'] = 'application/json';
        }
        $query = is_array($query) ? http_build_query($query, encoding_type: PHP_QUERY_RFC3986) : $query;
        return $this->send($method, $url . ($query === '' ? '' : "?$query"), $headers, $text);
    }

    /** @param array<string, string> $headers */
    public function send(string $method, string $url, array $headers, ?string $body): mixed
    {
        $this->curl ??= curl_init();
        curl_reset($this->curl);
        $lines = array_map(fn($name, $value) => "$name: $value", array_keys($headers), $headers);
        curl_setopt_array($this->curl, [
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_CUSTOMREQUEST => $method,
            // Without "Expect", which costs a trip.
            CURLOPT_HTTPHEADER => [...$lines, 'accept: application/json', 'expect:'],
            CURLOPT_PROTOCOLS_STR => 'http,https',
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_URL => $url,
        ]);
        if ($body !== null) {
            curl_setopt($this->curl, CURLOPT_POSTFIELDS, $body);
        }
        $answer = curl_exec($this->curl);
        if ($answer === false) {
            throw new MultivrsException('Multivrs can\'t be reached: ' . curl_error($this->curl), errorCode: 'unreachable');
        }
        $status = curl_getinfo($this->curl, CURLINFO_RESPONSE_CODE);
        $body = json_decode($answer, true);
        if ($status >= 200 && $status < 300) {
            return $body;
        }
        $error = is_array($body) ? $body['error'] ?? [] : [];
        if (is_string($error)) {
            throw new MultivrsException($body['error_description'] ?? $error, $status, $error);
        }
        throw new MultivrsException(
            $error['details'][0]['message'] ?? $error['message'] ?? "Multivrs answered $status",
            $status,
            $error['code'] ?? 'unknown',
            $error['data'] ?? null,
        );
    }

    /** Only what was given. */
    public static function given(array $values): array
    {
        return array_filter($values, fn($value) => $value !== null);
    }

    public static function base64Url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    public static function fromBase64Url(string $text): ?string
    {
        $bytes = base64_decode(strtr($text, '-_', '+/'), true);
        return $bytes === false ? null : $bytes;
    }
}
