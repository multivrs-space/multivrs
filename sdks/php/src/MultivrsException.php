<?php

declare(strict_types=1);

namespace Multivrs;

/** Something Multivrs refused, or couldn't do. */
class MultivrsException extends \RuntimeException
{
    /**
     * @param string $errorCode Such as "forbidden", "conflict" or "not_found".
     * @param mixed $data What your function's own error came with.
     */
    public function __construct(
        string $message,
        public readonly int $status = 0,
        public readonly string $errorCode = 'unknown',
        public readonly mixed $data = null,
    ) {
        parent::__construct($message, $status);
    }
}
