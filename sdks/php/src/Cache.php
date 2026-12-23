<?php

declare(strict_types=1);

namespace Multivrs;

/** Where Auth's public keys wait for the next request. */
interface Cache
{
    public function get(string $name): ?string;

    public function set(string $name, string $value, int $seconds): void;
}
