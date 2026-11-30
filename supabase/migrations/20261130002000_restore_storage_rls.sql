-- Restore the storage.objects RLS policies from the source project.
-- The 1:1 migration copied storage.buckets + storage.objects rows but not
-- the policies, leaving RLS in default-deny state and breaking all uploads.

CREATE POLICY storage_read_authenticated
  ON storage.objects
  FOR SELECT
  TO public
  USING (auth.uid() IS NOT NULL);

CREATE POLICY storage_insert_authenticated
  ON storage.objects
  FOR INSERT
  TO public
  WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY storage_update_owner_or_staff
  ON storage.objects
  FOR UPDATE
  TO public
  USING (is_staff() OR (auth.uid())::text = ANY (string_to_array(name, '/'::text)))
  WITH CHECK (is_staff() OR (auth.uid())::text = ANY (string_to_array(name, '/'::text)));

CREATE POLICY storage_delete_owner_or_staff
  ON storage.objects
  FOR DELETE
  TO public
  USING (is_staff() OR (auth.uid())::text = ANY (string_to_array(name, '/'::text)));
