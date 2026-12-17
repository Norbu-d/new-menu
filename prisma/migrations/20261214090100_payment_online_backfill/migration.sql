-- Bills already paid by mBoB become online payments made with the mBoB app.
-- Frozen bill snapshots are left as issued; they still print "Online (mBoB)".
UPDATE "table_sessions" SET "payment_method" = 'online', "payment_app" = 'mbob' WHERE "payment_method" = 'mbob';
