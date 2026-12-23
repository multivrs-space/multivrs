-- The app's own people signing in as one of its users, to see what they see.
-- Who it really is, on the session and on the link that starts it.
ALTER TABLE sessions ADD COLUMN actor TEXT;
ALTER TABLE pending_sign_ins ADD COLUMN actor TEXT, ADD COLUMN actor_minutes INTEGER;

CREATE OR REPLACE FUNCTION webhook_session_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM enqueue_webhook(
        NEW.app_id,
        CASE WHEN TG_OP = 'INSERT' THEN 'session.created' ELSE 'session.ended' END,
        jsonb_build_object(
            'id', NEW.id,
            'user_id', NEW.user_id,
            'ip', NEW.ip,
            'user_agent', NEW.user_agent,
            'actor', NEW.actor,
            'created_at', NEW.created_at,
            'ended_at', NEW.revoked_at
        )
    );
    RETURN NULL;
END;
$$;
