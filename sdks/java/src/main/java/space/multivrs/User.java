package space.multivrs;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import java.time.Instant;

/** Someone who uses your app. */
public record User(
    String id,
    @JsonProperty("external_id") String externalId,
    String email,
    String username,
    String name,
    @JsonProperty("image_url") String imageUrl,
    boolean banned,
    boolean guest,
    @JsonProperty("public_metadata") JsonNode publicMetadata,
    @JsonProperty("private_metadata") JsonNode privateMetadata,
    @JsonProperty("unsafe_metadata") JsonNode unsafeMetadata,
    @JsonProperty("created_at") Instant createdAt) {}
