ALTER TABLE images DROP CONSTRAINT IF EXISTS images_storage_driver_check;
ALTER TABLE images ADD CONSTRAINT images_storage_driver_check CHECK (storage_driver IN ('postgres','local_fs','s3','cloudinary'));
ALTER TABLE private_photos DROP CONSTRAINT IF EXISTS private_photos_storage_driver_check;
ALTER TABLE private_photos ADD CONSTRAINT private_photos_storage_driver_check CHECK (storage_driver IN ('postgres','local_fs','s3','cloudinary'));
ALTER TABLE ephemeral_media DROP CONSTRAINT IF EXISTS ephemeral_media_storage_driver_check;
ALTER TABLE ephemeral_media ADD CONSTRAINT ephemeral_media_storage_driver_check CHECK (storage_driver IN ('postgres','local_fs','s3','cloudinary'));
ALTER TABLE encrypted_voice_notes DROP CONSTRAINT IF EXISTS encrypted_voice_notes_storage_driver_check;
ALTER TABLE encrypted_voice_notes ADD CONSTRAINT encrypted_voice_notes_storage_driver_check CHECK (storage_driver IN ('postgres','local_fs','s3','cloudinary'));
