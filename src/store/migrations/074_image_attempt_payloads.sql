-- Debug snapshots of one image generation attempt's provider exchange.
--
-- Written only while `developer.record_model_payloads` is on, the same switch
-- that records model call payloads. `request_json` is the request body with
-- inline image bytes replaced by a digest; `response_json` is the HTTP status
-- plus the response body, image data digested the same way. Existing attempts
-- have neither.

ALTER TABLE image_generation_attempts ADD COLUMN request_json TEXT;
ALTER TABLE image_generation_attempts ADD COLUMN response_json TEXT;
