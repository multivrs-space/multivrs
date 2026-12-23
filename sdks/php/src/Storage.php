<?php

declare(strict_types=1);

namespace Multivrs;

/** Your project's files. */
final class Storage
{
    private string $url;

    public function __construct(private Link $link, string $api, #[\SensitiveParameter] private string $key)
    {
        $this->url = "$api/api/v1/storage/files";
    }

    public function __debugInfo(): array
    {
        return [];
    }

    private function call(string $method, string $path = '', array $query = [], ?array $body = null): mixed
    {
        $headers = ['authorization' => "Bearer $this->key"];
        return $this->link->call($method, $this->url . $path, $headers, Link::given($query), $body);
    }

    /** @return array{files: list<array>, cursor: ?string} The cursor is null at the end. */
    public function list(?string $prefix = null, ?string $cursor = null, ?int $limit = null): array
    {
        return $this->call('GET', query: ['prefix' => $prefix, 'cursor' => $cursor, 'limit' => $limit]);
    }

    /** Save a file. Public ones open for anyone with the address. */
    public function put(
        string $pathname,
        string $content,
        ?string $contentType = null,
        string $visibility = 'public',
        bool $overwrite = false,
    ): array {
        $prepared = $this->call('POST', body: Link::given([
            'pathname' => $pathname,
            'size' => strlen($content),
            'contentType' => $contentType,
            'visibility' => $visibility,
            'overwrite' => $overwrite,
        ]));
        $this->link->send('PUT', $prepared['uploadUrl'], $prepared['headers'], $content);
        return $this->call('POST', '/complete', body: ['pathname' => $pathname]);
    }

    /** An address for a file. A private one's stops working after `expiresIn` seconds. */
    public function url(string $pathname, ?int $expiresIn = null): string
    {
        return $this->call('POST', '/url', body: Link::given(['pathname' => $pathname, 'expiresIn' => $expiresIn]))['url'];
    }

    /** Delete files. Returns how many there were. */
    public function delete(string ...$pathnames): int
    {
        return $pathnames ? $this->call('DELETE', body: ['pathnames' => array_values($pathnames)])['deleted'] : 0;
    }

    /**
     * Answer uploads from the browser. Give it the JSON your route got, and send back what it
     * returns, as JSON.
     *
     * @param callable(array{pathname: string, contentType: string, size: int}): array $allow
     *     Returns where it goes, such as `['pathname' => "avatars/$id.png", 'overwrite' => true]`.
     *     Throw to refuse. Never trust the path the browser asked for.
     */
    public function handleUpload(array $body, callable $allow): array
    {
        if (is_string($body['ticket'] ?? null)) {
            $pathname = $this->ticketAllows($body['ticket'])
                ?? throw new MultivrsException('That upload ran out', 403, 'forbidden');
            return $this->call('POST', '/complete', body: ['pathname' => $pathname]);
        }
        $asked = [
            'pathname' => (string) ($body['pathname'] ?? ''),
            'contentType' => (string) ($body['contentType'] ?? 'application/octet-stream'),
            'size' => (int) ($body['size'] ?? 0),
        ];
        $allowed = $allow($asked);
        $prepared = $this->call('POST', body: ['contentType' => $asked['contentType'], 'size' => $asked['size']] + $allowed);
        return [
            'headers' => $prepared['headers'],
            'ticket' => $this->ticket($allowed['pathname'], $prepared['expiresIn'] * 2),
            'uploadUrl' => $prepared['uploadUrl'],
        ];
    }

    private function sign(string $body): string
    {
        return Link::base64Url(hash_hmac('sha256', $body, "upload-ticket:$this->key", true));
    }

    /** Lets a browser finish the one upload it was allowed to start. */
    private function ticket(string $pathname, int $seconds): string
    {
        $body = Link::base64Url(json_encode(['expires' => (time() + $seconds) * 1000, 'pathname' => $pathname], JSON_THROW_ON_ERROR));
        return $body . '.' . $this->sign($body);
    }

    private function ticketAllows(string $ticket): ?string
    {
        [$body, $signature] = explode('.', $ticket, 2) + ['', ''];
        if (!hash_equals($this->sign($body), $signature)) {
            return null;
        }
        $says = json_decode(Link::fromBase64Url($body) ?? '', true);
        return ($says['expires'] ?? 0) > time() * 1000 ? $says['pathname'] : null;
    }
}
