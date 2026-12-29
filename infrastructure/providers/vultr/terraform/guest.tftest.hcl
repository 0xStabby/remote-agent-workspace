mock_provider "vultr" {}
run "restricted_guest" {
  command = plan
  variables {
    token = "unused"
    guest = {
      name    = "example", region = "yto", plan = "vc2-2c-4gb", os = 2284
      backups = false, ddos_protection = false
      source  = "192.0.2.10", prefix = 32, cloud_init = "#cloud-config\n"
    }
  }
  assert {
    condition     = vultr_firewall_rule.ssh.subnet_size == 32 && vultr_firewall_rule.ssh.port == "22" && !vultr_instance.guest.enable_ipv6 && vultr_instance.guest.backups == "disabled" && !vultr_instance.guest.ddos_protection
    error_message = "SSH must be restricted to a single IPv4 source."
  }
}
run "optional_services" {
  command = plan
  variables {
    token = "unused"
    guest = {
      name    = "example", region = "yto", plan = "vc2-2c-4gb", os = 2284
      backups = true, ddos_protection = true
      source  = "192.0.2.10", prefix = 32, cloud_init = "#cloud-config\n"
    }
  }
  assert {
    condition     = vultr_firewall_rule.ssh.subnet_size == 32 && vultr_firewall_rule.ssh.port == "22" && !vultr_instance.guest.enable_ipv6 && vultr_instance.guest.backups == "enabled" && vultr_instance.guest.ddos_protection
    error_message = "SSH must be restricted to a single IPv4 source."
  }
}
