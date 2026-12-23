# The password is generated during apply and written to two places. It is
# ephemeral and passed through write-only arguments, so it is never in the state.
ephemeral "random_password" "database" {
  length  = 40
  special = false
}

resource "aws_secretsmanager_secret" "database_url" {
  name = "${local.name}/database-url"
}

resource "aws_secretsmanager_secret_version" "database_url" {
  secret_id = aws_secretsmanager_secret.database_url.id
  # Encrypted, but the server's certificate is not verified: the RDS root is not in Node's own list.
  # To verify it, add the RDS bundle to the images and set NODE_EXTRA_CA_CERTS.
  secret_string_wo = format(
    "postgres://%s:%s@%s/%s?uselibpqcompat=true&sslmode=require",
    aws_db_instance.main.username,
    ephemeral.random_password.database.result,
    aws_db_instance.main.endpoint,
    aws_db_instance.main.db_name,
  )
  secret_string_wo_version = var.database_password_version
}

# Encrypts the customers' signing secrets. Terraform creates only the empty
# secret: whoever loses this key loses every signing secret, so a person sets
# it once and keeps a copy. The tasks do not start before it has a value.
resource "aws_secretsmanager_secret" "encryption_key" {
  name                    = "${local.name}/encryption-key"
  recovery_window_in_days = 30
}
