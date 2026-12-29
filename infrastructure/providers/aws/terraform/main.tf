terraform {
  required_version = "= 1.15.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 6.75.0"
    }
  }
}
variable "guest" {
  type = object({
    name = string, request = string, region = string, plan = string, image = string, source = string, cloud_init = string, key_name = string,
    vpc  = string, subnet = string, disk = number, account = string
  })
}
provider "aws" {
  region              = var.guest.region
  allowed_account_ids = [var.guest.account]
  max_retries         = 0
}
resource "aws_security_group" "guest" {
  lifecycle { prevent_destroy = true }
  name   = "raw-${var.guest.request}"
  vpc_id = var.guest.vpc
  ingress {
    protocol    = "tcp"
    from_port   = 22
    to_port     = 22
    cidr_blocks = ["${var.guest.source}/32"]
  }
  egress {
    protocol    = "-1"
    from_port   = 0
    to_port     = 0
    cidr_blocks = ["0.0.0.0/0"]
  }
}
resource "aws_instance" "guest" {
  lifecycle { prevent_destroy = true }
  ami                         = var.guest.image
  instance_type               = var.guest.plan
  subnet_id                   = var.guest.subnet
  vpc_security_group_ids      = [aws_security_group.guest.id]
  key_name                    = var.guest.key_name
  user_data                   = var.guest.cloud_init
  associate_public_ip_address = true
  monitoring                  = false
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "disabled"
  }
  root_block_device {
    volume_type           = "gp3"
    volume_size           = var.guest.disk
    encrypted             = true
    delete_on_termination = true
  }
  tags = { Name = var.guest.name, raw = var.guest.request }
}
output "resource_id" { value = aws_instance.guest.id }
output "addresses" {
  value     = [[aws_instance.guest.public_ip]]
  sensitive = true
}
