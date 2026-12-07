-- SuaraKota M0 Database Schema & Least-Privilege Role Initialization
-- Runs once on fresh PostgreSQL + PostGIS volume initialization.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Dedicated roles (non-superuser, least privilege)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'suarakota_auth') THEN
    CREATE ROLE suarakota_auth LOGIN PASSWORD 'sk_dev_auth_pass_change_me';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'suarakota_core') THEN
    CREATE ROLE suarakota_core LOGIN PASSWORD 'sk_dev_core_pass_change_me';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'suarakota_worker') THEN
    CREATE ROLE suarakota_worker LOGIN PASSWORD 'sk_dev_worker_pass_change_me';
  END IF;
END
$$;

-- Separate schemas owned by their respective services
CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION suarakota_auth;
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION suarakota_core;

-- Revoke cross-schema public/default access
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO suarakota_auth, suarakota_core, suarakota_worker;

-- Ensure PostGIS functions in public schema are callable
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO suarakota_core, suarakota_worker;

-- Auth role has NO privileges on app schema
REVOKE ALL ON SCHEMA app FROM suarakota_auth;

-- Core role has NO write privileges on auth schema (read-only only if explicitly needed later; none by default)
REVOKE ALL ON SCHEMA auth FROM suarakota_core;
REVOKE ALL ON SCHEMA auth FROM suarakota_worker;

-- Worker can access app schema (granular table grants applied after app migrations run)
GRANT USAGE ON SCHEMA app TO suarakota_worker;

ALTER ROLE suarakota_auth SET search_path TO auth, public;
ALTER ROLE suarakota_core SET search_path TO app, public;
ALTER ROLE suarakota_worker SET search_path TO app, public;
