mock_provider "aws" {}
run "private_guest" {
  command = plan
  variables {
    guest = { name = "example", request = "11111111-1111-4111-8111-111111111111", source = "192.0.2.1", key_name = "dev", cloud_init = "#cloud-config\n", region = "us-east-1", plan = "m6i.large", image = "ami-0123456789abcdef0", vpc = "vpc-0123456789abcdef0", subnet = "subnet-0123456789abcdef0", disk = 32, account = "123456789012" }
  }
}
