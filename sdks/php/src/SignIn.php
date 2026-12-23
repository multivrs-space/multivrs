<?php

declare(strict_types=1);

namespace Multivrs;

/** Send the browser to `url`. Keep the other two until the callback, in the session. */
final readonly class SignIn
{
    public function __construct(public string $url, public string $state, public string $codeVerifier)
    {
    }
}
