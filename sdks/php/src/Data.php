<?php

declare(strict_types=1);

namespace Multivrs;

/** Your database: tables, documents and your functions. */
final class Data
{
    private string $url;

    public function __construct(
        private Link $link,
        string $url,
        #[\SensitiveParameter] private string $key,
        #[\SensitiveParameter] private ?string $token = null,
    ) {
        $this->url = rtrim($url, '/');
    }

    public function __debugInfo(): array
    {
        return ['url' => $this->url];
    }

    /** The same database as the person whose access token this is, under your rules. */
    public function asUser(#[\SensitiveParameter] string $token): self
    {
        return new self($this->link, $this->url, $this->key, $token);
    }

    public function table(string $name): Table
    {
        return new Table($this, rawurlencode($name));
    }

    public function documents(string $collection): Collection
    {
        return new Collection($this, 'documents/' . rawurlencode($collection));
    }

    /** Run one of your functions: `run('messages.send', ['room' => '1'])`. */
    public function run(string $function, array $args = []): mixed
    {
        return $this->call('POST', 'functions/' . rawurlencode($function), body: (object) $args)['data'];
    }

    /**
     * Changes to documents that all happen, or none do. At most 100.
     *
     *     [['do' => 'create', 'collection' => 'logs', 'data' => ['text' => 'Hi']]]
     */
    public function batch(array $changes): void
    {
        if ($changes) {
            $this->call('POST', 'documents/~batch', body: $changes);
        }
    }

    /**
     * @internal
     * @param list<array{string, string}> $steps
     */
    public function call(string $method, string $path, array $steps = [], mixed $body = null): array
    {
        $headers = ['x-api-key' => $this->key];
        if ($this->token !== null) {
            $headers['authorization'] = "Bearer $this->token";
        }
        $query = implode('&', array_map(fn($step) => $step[0] . '=' . rawurlencode($step[1]), $steps));
        return $this->link->call($method, "$this->url/v1/$path", $headers, $query, $body);
    }
}
