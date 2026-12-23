<?php

declare(strict_types=1);

namespace Multivrs;

/**
 * A collection's documents, or some of them. `foreach` goes through every one,
 * a page at a time, however many there are.
 *
 * `version` anywhere: only if the document is still at it, or a "conflict".
 */
final class Collection extends Asking
{
    /** `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` or `contains`. A field inside another is `author.name`. */
    public function where(string $field, string $operator, mixed $value): static
    {
        return $this->filter(json_encode([$field, $operator, $value], JSON_THROW_ON_ERROR));
    }

    public function order(string $field, string $direction = 'asc'): static
    {
        return $this->shaped('order', "$field.$direction");
    }

    /** At most 1,000; 100 without it. */
    public function limit(int $documents): static
    {
        return $this->shaped('limit', $documents);
    }

    public function after(string $next): static
    {
        return $this->shaped('after', $next);
    }

    /** Documents with these words, best first, each with its `_score`. */
    public function search(string $words): static
    {
        return $this->shaped('search', $words);
    }

    /**
     * Those whose vector is closest, closest first. With `search`, both count.
     *
     * @param list<float> $vector
     */
    public function near(string $field, array $vector): static
    {
        return $this->shaped('near', json_encode([$field, $vector], JSON_THROW_ON_ERROR));
    }

    public function page(): Page
    {
        $body = $this->data->call('GET', $this->path, $this->steps());
        return new Page($body['data'], $body['next'] ?? null);
    }

    /** @return list<array<string, mixed>> */
    public function list(): array
    {
        return $this->page()->documents;
    }

    public function first(): ?array
    {
        return $this->limit(1)->list()[0] ?? null;
    }

    public function getIterator(): \Generator
    {
        $query = $this;
        do {
            $page = $query->page();
            foreach ($page->documents as $document) {
                yield $document;
            }
            $query = $page->next === null ? null : $query->after($page->next);
        } while ($query);
    }

    /** Throws with the code "not_found" if it isn't there. */
    public function get(string $id): array
    {
        return $this->one('GET', $id);
    }

    /** Add one, with an `_id` of your own if you like. */
    public function create(array $body): array
    {
        return $this->data->call('POST', $this->path, body: (object) $body)['data'];
    }

    /** Replace the whole document, or make it if it isn't there. */
    public function set(string $id, array $body, ?int $version = null): array
    {
        return $this->one('PUT', $id, (object) $body, $version);
    }

    /**
     * Changes made where the document is, so two people's don't undo each other.
     *
     * @param array<string, mixed> $push Add each to the end of a list.
     * @param list<string> $remove
     */
    public function update(
        string $id,
        array $set = [],
        array $increment = [],
        array $push = [],
        array $remove = [],
        ?int $version = null,
    ): array {
        $changes = array_filter(['set' => $set, 'increment' => $increment, 'push' => $push, 'remove' => $remove]);
        return $this->one('PATCH', $id, (object) $changes, $version);
    }

    public function delete(string $id, ?int $version = null): void
    {
        $this->one('DELETE', $id, version: $version);
    }

    private function one(string $method, string $id, ?object $body = null, ?int $version = null): mixed
    {
        $steps = $version === null ? [] : [['version', (string) $version]];
        return $this->data->call($method, $this->path . '/' . rawurlencode($id), $steps, $body)['data'];
    }
}
