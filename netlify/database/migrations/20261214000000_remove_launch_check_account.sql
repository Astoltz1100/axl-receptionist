-- Remove the test account used to check the live AI agent at launch.
DELETE FROM users WHERE email = 'launch-check@example.com';
