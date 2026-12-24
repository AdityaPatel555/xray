import { Command } from "commander";

const program = new Command();

program
  .name("xray")
  .version("0.1.0")
  .description("Full-stack causal flight recorder for local web development");

program.parse();
