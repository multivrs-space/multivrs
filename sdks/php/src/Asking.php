<?php

declare(strict_types=1);

namespace Multivrs;

/** A question. Each step gives a new one, so any can be kept. */
abstract class Asking implements \IteratorAggregate
{
    /** @var list<array{string, string}> */
    protected array $filters = [];
    /** @var array<string, string> */
    protected array $shape = [];

    /** @internal */
    public function __construct(protected Data $data, protected string $path)
    {
    }

    protected function filter(string $filter, string $name = 'filter'): static
    {
        $next = clone $this;
        $next->filters[] = [$name, $filter];
        return $next;
    }

    protected function shaped(string $name, string|int $value): static
    {
        $next = clone $this;
        $next->shape[$name] = (string) $value;
        return $next;
    }

    protected function steps(): array
    {
        return [...$this->filters, ...array_map(null, array_keys($this->shape), array_values($this->shape))];
    }
}
