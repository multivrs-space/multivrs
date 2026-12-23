<?php

declare(strict_types=1);

namespace Multivrs;

final readonly class Page
{
    /**
     * @param list<array<string, mixed>> $documents
     * @param ?string $next Goes to `after`, for the next page. Null at the end.
     */
    public function __construct(public array $documents, public ?string $next)
    {
    }
}
