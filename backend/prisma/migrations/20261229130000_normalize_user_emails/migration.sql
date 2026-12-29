-- Accounts are looked up by lowercase address from now on.
--
-- Accounts whose addresses differ only in case are left exactly as they are:
-- choosing one of them is a decision about somebody's data, not a migration's.
UPDATE "users" AS u
SET "email" = lower(u."email")
WHERE u."email" <> lower(u."email")
  AND NOT EXISTS (
    SELECT 1 FROM "users" AS o
    WHERE o."id" <> u."id" AND lower(o."email") = lower(u."email")
  );
