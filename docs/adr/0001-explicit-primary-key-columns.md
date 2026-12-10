# Use explicit PostgreSQL primary key column names

TechTracker names physical primary key columns after their entity, such as `batch_id` and `task_assignment_id`, with `prt_id` for `PasswordResetToken`. These names make ownership clear in joins and in the data dictionary. Prisma maps each physical column to the existing `.id` field, and the HTTP API continues to expose `id`, preserving compatibility for application callers and clients.

For an existing database, apply [the rename migration](../../prisma/sql/rename_pk_columns.sql) before running `prisma db push` with the updated schema or starting the updated backend. Coordinate the change with the backend rollout so queries use the matching column names. PostgreSQL renames the columns in place, preserving key values and their foreign-key relationships. [PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/17/sql-altertable.html)
