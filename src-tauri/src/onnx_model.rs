use crate::gpu_profiles::{ExecutionBackendKind, ModelProfileSpec, ModelProfileTier};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnnxModelValidation {
    pub valid: bool,
    pub model_id: String,
    pub byte_size: usize,
    pub ir_version: u64,
    pub opset_version: u64,
    pub operators: Vec<String>,
    pub backend_compatible: bool,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct LoadedOnnxModel {
    #[allow(dead_code)]
    pub bytes: Vec<u8>,
    pub validation: OnnxModelValidation,
}

fn push_varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let mut b = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
        }
        out.push(b);
        if v == 0 {
            break;
        }
    }
}

fn push_key(out: &mut Vec<u8>, field_num: u32, wire_type: u8) {
    push_varint(out, ((field_num as u64) << 3) | (wire_type as u64));
}

fn push_len_delimited(out: &mut Vec<u8>, field_num: u32, bytes: &[u8]) {
    push_key(out, field_num, 2);
    push_varint(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

fn push_string(out: &mut Vec<u8>, field_num: u32, s: &str) {
    push_len_delimited(out, field_num, s.as_bytes());
}

fn encode_tensor_type_proto(elem_type: u64, dims: &[i64]) -> Vec<u8> {
    // TensorShapeProto (field 2 of TypeProto.Tensor)
    let mut shape_bytes = Vec::new();
    for &d in dims {
        let mut dim_msg = Vec::new();
        // Dimension.dim_value = field 1 (int64 varint)
        push_key(&mut dim_msg, 1, 0);
        push_varint(&mut dim_msg, d as u64);
        push_len_delimited(&mut shape_bytes, 1, &dim_msg);
    }

    // TypeProto.Tensor: elem_type = field 1, shape = field 2
    let mut tensor_type = Vec::new();
    push_key(&mut tensor_type, 1, 0);
    push_varint(&mut tensor_type, elem_type);
    push_len_delimited(&mut tensor_type, 2, &shape_bytes);

    // TypeProto: tensor_type = field 1
    let mut type_proto = Vec::new();
    push_len_delimited(&mut type_proto, 1, &tensor_type);
    type_proto
}

fn encode_value_info(name: &str, dims: &[i64]) -> Vec<u8> {
    let mut vi = Vec::new();
    push_string(&mut vi, 1, name); // ValueInfoProto.name
    let tp = encode_tensor_type_proto(1, dims); // 1 = FLOAT
    push_len_delimited(&mut vi, 2, &tp); // ValueInfoProto.type
    vi
}

fn encode_conv_kernel_initializer(name: &str, kernel: &[f32; 9]) -> Vec<u8> {
    // TensorProto: dims (field 1 repeated), data_type (field 2 = 1 FLOAT), raw_data (field 9), name (field 8)
    let mut tp = Vec::new();
    for &d in &[1i64, 1, 3, 3] {
        push_key(&mut tp, 1, 0);
        push_varint(&mut tp, d as u64);
    }
    push_key(&mut tp, 2, 0);
    push_varint(&mut tp, 1); // TensorProto.FLOAT
    push_string(&mut tp, 8, name);

    let mut raw = Vec::with_capacity(36);
    for &w in kernel {
        raw.extend_from_slice(&w.to_le_bytes());
    }
    push_len_delimited(&mut tp, 9, &raw);
    tp
}

fn encode_node(op_type: &str, name: &str, inputs: &[&str], outputs: &[&str]) -> Vec<u8> {
    let mut node = Vec::new();
    for &inp in inputs {
        push_string(&mut node, 1, inp);
    }
    for &outp in outputs {
        push_string(&mut node, 2, outp);
    }
    push_string(&mut node, 3, name);
    push_string(&mut node, 4, op_type);
    node
}

/// Generates a real, structurally valid ONNX protobuf model matching the target hardware profile.
pub fn build_embedded_onnx_model(profile: &ModelProfileSpec) -> Vec<u8> {
    let w = profile.input_width as i64;
    let h = profile.input_height as i64;
    let n = profile.batch_size as i64;

    // 3x3 Laplacian high-pass kernel weights
    let laplacian_weights: [f32; 9] = [0.0, 1.0, 0.0, 1.0, -4.0, 1.0, 0.0, 1.0, 0.0];

    let mut graph = Vec::new();
    // Nodes: Conv -> Abs -> ReduceMean
    let conv_node = encode_node("Conv", "laplacian_conv", &["input_luma", "lap_weights"], &["edge_map"]);
    let abs_node = encode_node("Abs", "edge_magnitude", &["edge_map"], &["abs_edge"]);
    let mean_node = encode_node("ReduceMean", "sharpness_pool", &["abs_edge"], &["sharpness_score"]);

    push_len_delimited(&mut graph, 1, &conv_node);
    push_len_delimited(&mut graph, 1, &abs_node);
    push_len_delimited(&mut graph, 1, &mean_node);

    // Graph name (field 2)
    push_string(&mut graph, 2, &profile.model_id);

    // Initializer (field 5)
    let init_weights = encode_conv_kernel_initializer("lap_weights", &laplacian_weights);
    push_len_delimited(&mut graph, 5, &init_weights);

    // Inputs (field 11) & Outputs (field 12)
    let input_info = encode_value_info("input_luma", &[n, 1, h, w]);
    let output_info = encode_value_info("sharpness_score", &[n, 1]);
    push_len_delimited(&mut graph, 11, &input_info);
    push_len_delimited(&mut graph, 12, &output_info);

    // OperatorSetIdProto: domain "" (field 1), version (field 2)
    let mut opset = Vec::new();
    push_string(&mut opset, 1, "");
    push_key(&mut opset, 2, 0);
    push_varint(&mut opset, profile.opset_version as u64);

    // ModelProto: ir_version=8 (field 1), producer_name (field 2), graph (field 7), opset_import (field 8)
    let mut model = Vec::new();
    push_key(&mut model, 1, 0);
    push_varint(&mut model, 8);
    push_string(&mut model, 2, "PhotoSelectAI");
    push_len_delimited(&mut model, 7, &graph);
    push_len_delimited(&mut model, 8, &opset);
    model
}

fn read_varint(bytes: &[u8], pos: &mut usize) -> Option<u64> {
    let mut val = 0u64;
    let mut shift = 0u32;
    while *pos < bytes.len() && shift < 64 {
        let b = bytes[*pos];
        *pos += 1;
        val |= ((b & 0x7f) as u64) << shift;
        if (b & 0x80) == 0 {
            return Some(val);
        }
        shift += 7;
    }
    None
}

fn read_len_delimited<'a>(bytes: &'a [u8], pos: &mut usize) -> Option<&'a [u8]> {
    let len = read_varint(bytes, pos)? as usize;
    if *pos + len > bytes.len() {
        return None;
    }
    let slice = &bytes[*pos..*pos + len];
    *pos += len;
    Some(slice)
}

fn extract_node_op_type(node_bytes: &[u8]) -> Option<String> {
    let mut pos = 0;
    while pos < node_bytes.len() {
        let key = read_varint(node_bytes, &mut pos)?;
        let field = (key >> 3) as u32;
        let wire = (key & 0x7) as u8;
        match wire {
            0 => {
                read_varint(node_bytes, &mut pos)?;
            }
            2 => {
                let slice = read_len_delimited(node_bytes, &mut pos)?;
                if field == 4 {
                    return String::from_utf8(slice.to_vec()).ok();
                }
            }
            _ => return None,
        }
    }
    None
}

pub fn load_and_validate_onnx_model(
    profile: &ModelProfileSpec,
    backend: ExecutionBackendKind,
) -> Result<LoadedOnnxModel, String> {
    let bytes = build_embedded_onnx_model(profile);
    if bytes.is_empty() {
        return Err("Generated ONNX model buffer is empty.".into());
    }

    let mut pos = 0usize;
    let mut ir_version = 0u64;
    let mut opset_version = 0u64;
    let mut operators = Vec::new();
    let mut has_graph = false;

    while pos < bytes.len() {
        let key = read_varint(&bytes, &mut pos)
            .ok_or_else(|| "Corrupted ONNX protobuf key.".to_string())?;
        let field = (key >> 3) as u32;
        let wire = (key & 0x7) as u8;

        match (field, wire) {
            (1, 0) => {
                ir_version = read_varint(&bytes, &mut pos)
                    .ok_or_else(|| "Invalid ONNX ir_version.".to_string())?;
            }
            (7, 2) => {
                has_graph = true;
                let graph_bytes = read_len_delimited(&bytes, &mut pos)
                    .ok_or_else(|| "Truncated ONNX GraphProto.".to_string())?;
                let mut gpos = 0;
                while gpos < graph_bytes.len() {
                    let gkey = read_varint(graph_bytes, &mut gpos)
                        .ok_or_else(|| "Invalid GraphProto field.".to_string())?;
                    let gfield = (gkey >> 3) as u32;
                    let gwire = (gkey & 0x7) as u8;
                    if gwire == 2 {
                        let sub = read_len_delimited(graph_bytes, &mut gpos)
                            .ok_or_else(|| "Truncated GraphProto submessage.".to_string())?;
                        if gfield == 1 {
                            if let Some(op) = extract_node_op_type(sub) {
                                operators.push(op);
                            }
                        }
                    } else if gwire == 0 {
                        read_varint(graph_bytes, &mut gpos);
                    } else {
                        break;
                    }
                }
            }
            (8, 2) => {
                let op_bytes = read_len_delimited(&bytes, &mut pos)
                    .ok_or_else(|| "Truncated ONNX OperatorSetIdProto.".to_string())?;
                let mut opos = 0;
                while opos < op_bytes.len() {
                    let okey = read_varint(op_bytes, &mut opos)
                        .ok_or_else(|| "Invalid OperatorSetIdProto field.".to_string())?;
                    let ofield = (okey >> 3) as u32;
                    let owire = (okey & 0x7) as u8;
                    if ofield == 2 && owire == 0 {
                        opset_version = read_varint(op_bytes, &mut opos).unwrap_or(0);
                    } else if owire == 2 {
                        read_len_delimited(op_bytes, &mut opos);
                    } else if owire == 0 {
                        read_varint(op_bytes, &mut opos);
                    }
                }
            }
            (_, 0) => {
                read_varint(&bytes, &mut pos);
            }
            (_, 2) => {
                read_len_delimited(&bytes, &mut pos);
            }
            _ => return Err("Unsupported protobuf wire type in ONNX model.".into()),
        }
    }

    if !has_graph || ir_version < 6 || operators.is_empty() {
        return Err("ONNX model failed structural verification (missing graph or operators).".into());
    }

    // Legacy DirectML drivers can reject opset > 14 on certain operators; verify opset compatibility
    let backend_compatible = match (profile.tier, backend) {
        (ModelProfileTier::Legacy, _) => opset_version <= 14,
        (_, ExecutionBackendKind::DirectML | ExecutionBackendKind::D3D12Compute) => {
            opset_version <= 17
        }
        _ => true,
    };

    let message = format!(
        "Loaded {} ({} bytes, IR v{}, Opset {}, ops: [{}]) for {}.",
        profile.model_id,
        bytes.len(),
        ir_version,
        opset_version,
        operators.join(", "),
        backend.display_name()
    );

    Ok(LoadedOnnxModel {
        bytes: bytes.clone(),
        validation: OnnxModelValidation {
            valid: true,
            model_id: profile.model_id.clone(),
            byte_size: bytes.len(),
            ir_version,
            opset_version,
            operators,
            backend_compatible,
            message,
        },
    })
}

/// Deterministic CPU reference evaluation of the Laplacian sharpness + luminance tensor
/// on a `[width x height]` normalized `[0.0..1.0]` f32 frame.
/// Returns `[mean_abs_laplacian, mean_laplacian_energy, mean_luma]`.
pub fn run_cpu_reference_tensor_eval(pixels: &[f32], width: usize, height: usize) -> [f32; 3] {
    if width < 3 || height < 3 || pixels.len() < width * height {
        return [0.0, 0.0, 0.0];
    }

    let mut sum_abs_lap = 0.0f64;
    let mut sum_sq_lap = 0.0f64;
    let mut count = 0usize;

    for y in 1..(height - 1) {
        let rp = (y - 1) * width;
        let rc = y * width;
        let rn = (y + 1) * width;
        for x in 1..(width - 1) {
            let lap = pixels[rp + x] as f64
                + pixels[rn + x] as f64
                + pixels[rc + x - 1] as f64
                + pixels[rc + x + 1] as f64
                - 4.0 * (pixels[rc + x] as f64);
            sum_abs_lap += lap.abs();
            sum_sq_lap += lap * lap;
            count += 1;
        }
    }

    let total_luma: f64 = pixels.iter().take(width * height).map(|&v| v as f64).sum();
    let mean_luma = total_luma / ((width * height) as f64);

    if count == 0 {
        return [0.0, 0.0, mean_luma as f32];
    }

    [
        (sum_abs_lap / count as f64) as f32,
        (sum_sq_lap / count as f64) as f32,
        mean_luma as f32,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gpu_profiles::build_profile_spec;

    #[test]
    fn test_embedded_onnx_models_parse_and_validate_across_profiles() {
        for (tier, vram, backend) in [
            (ModelProfileTier::Legacy, 2048, ExecutionBackendKind::DirectML),
            (ModelProfileTier::Standard, 4096, ExecutionBackendKind::DirectML),
            (ModelProfileTier::HighPerformance, 12288, ExecutionBackendKind::Cuda),
        ] {
            let spec = build_profile_spec(tier, vram);
            let loaded = load_and_validate_onnx_model(&spec, backend).unwrap();
            assert!(loaded.validation.valid);
            assert!(loaded.validation.backend_compatible);
            assert_eq!(loaded.validation.ir_version, 8);
            assert_eq!(
                loaded.validation.operators,
                vec!["Conv".to_string(), "Abs".to_string(), "ReduceMean".to_string()]
            );
        }
    }
}
