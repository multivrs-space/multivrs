<?php

declare(strict_types=1);

namespace Multivrs;

final readonly class Tokens
{
    /** @param int $expiresIn Seconds. */
    public function __construct(
        public string $accessToken,
        public ?string $refreshToken,
        public ?string $idToken,
        public int $expiresIn,
    ) {
    }
}
