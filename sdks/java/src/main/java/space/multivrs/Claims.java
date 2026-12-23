package space.multivrs;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;

/**
 * What a token says.
 *
 * @param organization where they're working now, or null
 * @param actor which of your own people it really is, while they're signed in as this user, or null
 * @param all everything, your own claims included
 */
public record Claims(String userId, String sessionId, Organization organization, String actor, JsonNode all) {
  public record Organization(String id, String slug, String role, List<String> permissions, List<String> teams) {
    public Organization {
      permissions = permissions == null ? List.of() : List.copyOf(permissions);
      teams = teams == null ? List.of() : List.copyOf(teams);
    }
  }

  static Claims from(JsonNode all) {
    var org = all.hasNonNull("org") ? Link.as(all.get("org"), Organization.class) : null;
    return new Claims(all.get("sub").asText(), all.get("sid").asText(), org, all.path("act").path("sub").asText(null), all);
  }

  /** These three are about the organization they're working in. Without one, always false. */
  public boolean hasRole(String role) {
    return organization != null && role.equals(organization.role());
  }

  public boolean hasPermission(String permission) {
    return organization != null && organization.permissions().contains(permission);
  }

  public boolean inTeam(String team) {
    return organization != null && organization.teams().contains(team);
  }
}
