<?php

declare(strict_types=1);

namespace Multivrs;

final readonly class Sessions
{
    public function __construct(private Auth $auth)
    {
    }

    /** Is it still live? For when a minute-old token isn't fresh enough. */
    public function get(string $id): array
    {
        return $this->auth->call('GET', ['sessions', $id]);
    }

    public function revoke(string $id): void
    {
        $this->auth->call('POST', ['sessions', $id, 'revoke']);
    }
}
