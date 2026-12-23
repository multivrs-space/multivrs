<?php

declare(strict_types=1);

namespace Multivrs;

/** A table's rows, or some of them. */
final class Table extends Asking
{
    /** `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `like` or `ilike`. */
    public function where(string $column, string $operator, mixed $value): static
    {
        return $this->filter("$column.$operator." . self::text($value));
    }

    public function whereIn(string $column, array $values): static
    {
        return $this->filter("$column.in." . json_encode(array_map(self::text(...), array_values($values)), JSON_THROW_ON_ERROR));
    }

    public function whereNull(string $column): static
    {
        return $this->filter("$column.is.null");
    }

    public function whereNotNull(string $column): static
    {
        return $this->filter("$column.is.not_null");
    }

    /**
     * Rows for which at least one is so: `whereAny(['id', 'in', [1, 2]], ['paid', 'is', null])`.
     *
     * @param array{string, string, mixed} ...$tests
     */
    public function whereAny(array ...$tests): static
    {
        $texts = array_map(fn($test) => "$test[0].$test[1]." . match (true) {
            $test[1] === 'in' => self::json(array_map(self::text(...), array_values($test[2]))),
            $test[2] === null => 'null',
            default => self::text($test[2]),
        }, $tests);
        return $this->filter(self::json($texts), 'any');
    }

    /** Rows with all these words in these columns, best first. The last may be half typed. */
    public function search(string $words, string ...$columns): static
    {
        return $this->filter(self::json([$words, $columns]), 'search');
    }

    /**
     * Closest first to this vector, by a column that holds vectors.
     *
     * @param list<float> $vector
     */
    public function near(string $column, array $vector): static
    {
        return $this->shaped('near', self::json([$column, $vector]));
    }

    /**
     * Each row with those of another table that a foreign key joins to it. Give a query to
     * say which: `with($data->table('items')->order('price'), as: 'lines')`. `by` is the
     * key's column, where there are several; `many` is for a table that points at itself:
     * the rows that point at this one.
     */
    public function with(string|self $other, ?string $as = null, ?string $by = null, bool $many = false): static
    {
        $other = is_string($other) ? $this->data->table($other) : $other;
        $query = implode('&', array_map(fn($step) => $step[0] . '=' . rawurlencode($step[1]), $other->steps()));
        $all = json_decode($this->shape['with'] ?? '[]', true);
        $all[] = ['table' => rawurldecode($other->path), 'called' => $as, 'by' => $by, 'many' => $many, 'query' => $query];
        return $this->shaped('with', self::json($all));
    }

    /**
     * Numbers about the rows, one answer for each different `by`:
     * `totals(by: ['status'], count: true, sum: ['price'])`.
     *
     * @return list<array<string, mixed>>
     */
    public function totals(
        array $by = [],
        bool $count = false,
        array $sum = [],
        array $average = [],
        array $least = [],
        array $most = [],
    ): array {
        $what = self::json(compact('by', 'count', 'sum', 'average', 'least', 'most'));
        return $this->data->call('GET', $this->path, [...$this->filters, ['totals', $what]])['data'];
    }

    /** Again for a second column, for rows where the first is the same. */
    public function order(string $column, string $direction = 'asc'): static
    {
        $before = isset($this->shape['order']) ? $this->shape['order'] . ',' : '';
        return $this->shaped('order', "$before$column.$direction");
    }

    /** At most 1,000, which is also what you get without it. */
    public function limit(int $rows): static
    {
        return $this->shaped('limit', $rows);
    }

    public function offset(int $rows): static
    {
        return $this->shaped('offset', $rows);
    }

    /**
     * The rows, with only some columns if you name them.
     *
     * @return list<array<string, mixed>>
     */
    public function rows(string ...$columns): array
    {
        $only = $columns ? [['select', implode(',', $columns)]] : [];
        return $this->data->call('GET', $this->path, [...$this->steps(), ...$only])['data'];
    }

    public function getIterator(): \Traversable
    {
        return new \ArrayIterator($this->rows());
    }

    public function first(): ?array
    {
        return $this->limit(1)->rows()[0] ?? null;
    }

    public function count(): int
    {
        return $this->counted('GET', [...$this->filters, ['limit', '0'], ['count', 'true']]);
    }

    /** Change the rows. Needs a `where`. Returns how many changed. */
    public function update(array $changes): int
    {
        return $this->counted('PATCH', $this->filters, $changes);
    }

    /** Delete the rows. Needs a `where`. Returns how many there were. */
    public function delete(): int
    {
        return $this->counted('DELETE', $this->filters);
    }

    /** Add a row, or a list of them. Returns how many. */
    public function insert(array $rows): int
    {
        return $this->counted('POST', [], $rows);
    }

    /** Add one row and get it back, with what the database filled in. */
    public function create(array $row): array
    {
        return $this->data->call('POST', $this->path, [['select', '*']], $row)['data'][0];
    }

    /**
     * Add rows, or change those already there by these columns.
     *
     * @param list<string> $by
     */
    public function upsert(array $rows, array $by): int
    {
        return $this->counted('POST', [['on_conflict', implode(',', $by)]], $rows);
    }

    private function counted(string $method, array $steps, ?array $body = null): int
    {
        return $this->data->call($method, $this->path, $steps, $body)['count'];
    }

    private static function json(mixed $value): string
    {
        return json_encode($value, JSON_THROW_ON_ERROR);
    }

    private static function text(mixed $value): string
    {
        return match (true) {
            is_bool($value) => $value ? 'true' : 'false',
            $value instanceof \DateTimeInterface => $value->format('Y-m-d\TH:i:s.uP'),
            default => (string) $value,
        };
    }
}
