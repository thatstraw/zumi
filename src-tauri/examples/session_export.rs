//! Convert a Zumi session JSON export into CSV files using the same exporter
//! the app uses. Handy for scripting and for regenerating `examples/`.
//!
//! cargo run --example session_export -- <session.json> <out-prefix>

use zumi_lib::session::{export, SessionData};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let (Some(input), Some(prefix)) = (args.next(), args.next()) else {
        eprintln!("usage: session_export <session.json> <out-prefix>");
        std::process::exit(2);
    };
    let data: SessionData = serde_json::from_slice(&std::fs::read(&input)?)?;
    std::fs::write(
        format!("{prefix}-interfaces.csv"),
        export::session_to_csv(&data),
    )?;
    std::fs::write(
        format!("{prefix}-iperf3.csv"),
        export::iperf_intervals_to_csv(&data),
    )?;
    eprintln!(
        "wrote {prefix}-interfaces.csv and {prefix}-iperf3.csv ({} samples)",
        data.samples.len()
    );
    Ok(())
}
