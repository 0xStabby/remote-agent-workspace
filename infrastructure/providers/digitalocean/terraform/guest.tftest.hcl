mock_provider "digitalocean" {}
run "private_guest" {
  command = plan
  variables {
    token = "unused"
    guest = { name = "example", request = "11111111-1111-4111-8111-111111111111", source = "192.0.2.1", key_id = 12345, cloud_init = "#cloud-config\n", region = "nyc3", plan = "s-1vcpu-2gb", image = "ubuntu-24-04-x64" }
  }
}
