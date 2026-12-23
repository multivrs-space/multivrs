<?php

declare(strict_types=1);

namespace Multivrs\Laravel;

use Illuminate\Contracts\Foundation\Application;
use Illuminate\Routing\Router;
use Illuminate\Support\ServiceProvider;
use Multivrs\Cache;
use Multivrs\Multivrs;

/**
 * For Laravel, with nothing to set up: take `Multivrs` in any controller, and protect routes with
 * the `multivrs` middleware.
 *
 *     Route::get('/orders', …)->middleware('multivrs');
 *     Route::post('/refunds', …)->middleware('multivrs:permission=refunds:write');
 */
final class MultivrsServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->singleton(Multivrs::class, fn(Application $app) => new Multivrs(
            settings: $app->make('config')->get('services.multivrs', []),
            cache: new class ($app->make('cache.store')) implements Cache {
                public function __construct(private \Illuminate\Contracts\Cache\Repository $store)
                {
                }

                public function get(string $name): ?string
                {
                    return $this->store->get("multivrs:$name");
                }

                public function set(string $name, string $value, int $seconds): void
                {
                    $this->store->put("multivrs:$name", $value, $seconds);
                }
            },
        ));
    }

    public function boot(Router $router): void
    {
        $router->aliasMiddleware('multivrs', SignedIn::class);
    }
}
