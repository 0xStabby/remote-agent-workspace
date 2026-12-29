mock_provider "hcloud" {}
run "private_guest" {
  command = plan
  variables {
    token = "unused"
    guest = { name = "example", request = "11111111-1111-4111-8111-111111111111", source = "192.0.2.1", key_id = 12345, cloud_init = "#cloud-config\n", region = "fsn1", plan = "cx23", image = "ubuntu-24.04" }
  }
}
