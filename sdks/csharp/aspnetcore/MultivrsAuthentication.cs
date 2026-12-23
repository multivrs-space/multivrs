using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Multivrs.AspNetCore;

/// <summary>
/// Signs people in by the token their app sends, so <c>[Authorize]</c> and
/// <c>RequireAuthorization()</c> work as they always do.
/// <code>
/// builder.Services.AddMultivrs();
/// app.UseAuthentication();
/// app.UseAuthorization();
/// app.MapGet("/orders", (HttpContext context) => context.SignedIn()!.UserId).RequireAuthorization();
/// </code>
/// </summary>
public static class MultivrsAuthentication
{
    public const string Scheme = "Multivrs";
    private static readonly object Key = new();

    /// <summary>Adds <see cref="MultivrsClient"/> to take in any handler, and sign-in. Roles are their role in the organization.</summary>
    public static AuthenticationBuilder AddMultivrs(this IServiceCollection services, Action<MultivrsOptions>? configure = null)
    {
        services.TryAddSingleton(_ =>
        {
            var options = new MultivrsOptions();
            configure?.Invoke(options);
            return new MultivrsClient(options);
        });
        services.AddAuthorization();
        return services.AddAuthentication(Scheme).AddScheme<AuthenticationSchemeOptions, Handler>(Scheme, null);
    }

    /// <summary>Whoever is signed in, or null.</summary>
    public static Claims? SignedIn(this HttpContext context) => context.Items[Key] as Claims;

    private sealed class Handler(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder,
        MultivrsClient multivrs) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            var claims = await multivrs.Auth.FromHeaderAsync(Request.Headers.Authorization, Context.RequestAborted);
            if (claims is null)
            {
                return AuthenticateResult.NoResult();
            }
            Context.Items[Key] = claims;
            var identity = new ClaimsIdentity(MultivrsAuthentication.Scheme);
            identity.AddClaim(new Claim(ClaimTypes.NameIdentifier, claims.UserId));
            if (claims.Organization is { } org)
            {
                identity.AddClaim(new Claim(ClaimTypes.Role, org.Role));
                identity.AddClaims(org.Permissions.Select(one => new Claim("permission", one)));
                identity.AddClaims(org.Teams.Select(one => new Claim("team", one)));
            }
            return AuthenticateResult.Success(new(new ClaimsPrincipal(identity), MultivrsAuthentication.Scheme));
        }
    }
}
