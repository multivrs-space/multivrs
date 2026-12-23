package space.multivrs;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpFilter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;

/**
 * For Spring Boot, and any other server with servlets: lets only signed-in people through, and
 * keeps who they are at the request attribute "multivrs".
 *
 * <pre>{@code
 * @Bean
 * FilterRegistrationBean<SignedInFilter> signedIn(Multivrs multivrs) {
 *   var filter = new FilterRegistrationBean<>(new SignedInFilter(multivrs));
 *   filter.addUrlPatterns("/api/*");
 *   return filter;
 * }
 *
 * @GetMapping("/api/orders")
 * List<Order> orders(@RequestAttribute("multivrs") Claims person) { … }
 * }</pre>
 */
public final class SignedInFilter extends HttpFilter {
  private static final long serialVersionUID = 1L;

  private final transient Multivrs multivrs;

  public SignedInFilter(Multivrs multivrs) {
    this.multivrs = multivrs;
  }

  @Override
  protected void doFilter(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
      throws IOException, ServletException {
    // A browser asks this first, without the token.
    if (!request.getMethod().equals("OPTIONS")) {
      var claims = multivrs.auth().fromHeader(request.getHeader("authorization"));
      if (claims.isEmpty()) {
        response.setHeader("www-authenticate", "Bearer");
        response.sendError(HttpServletResponse.SC_UNAUTHORIZED);
        return;
      }
      request.setAttribute("multivrs", claims.get());
    }
    chain.doFilter(request, response);
  }
}
