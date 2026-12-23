<?php

declare(strict_types=1);

namespace Multivrs\Laravel;

use Illuminate\Http\Request;
use Multivrs\Multivrs;

/** Puts whoever is signed in at `$request->attributes->get('multivrs')`. A 401 for anyone else. */
final readonly class SignedIn
{
    public function __construct(private Multivrs $multivrs)
    {
    }

    public function handle(Request $request, \Closure $next, string ...$needs): mixed
    {
        $claims = $this->multivrs->auth->fromHeader($request->headers->get('authorization'));
        abort_if($claims === null, 401);
        foreach ($needs as $need) {
            [$what, $value] = explode('=', $need, 2) + [1 => ''];
            abort_unless(in_array($what, ['role', 'permission', 'team'], true) && $claims->allows(...[$what => $value]), 403);
        }
        $request->attributes->set('multivrs', $claims);
        return $next($request);
    }
}
