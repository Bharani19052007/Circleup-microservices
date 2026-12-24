import * as service from "../services/groupSettings.service.js";

// Derive actor identity exclusively from the existing authentication middleware.
function handle(operation, message) {
    return async (req, res) => {
        try {
            const data = await operation(req.params.groupId, req.user?.id, req.body);
            return res.status(200).json({ success: true, message, data });
        } catch (error) {
            if (error instanceof service.SettingsError) {
                return res.status(error.statusCode).json({ success: false, message: error.message });
            }
            console.error("Group settings operation failed", operation.name, error?.code);
            return res.status(500).json({ success: false, message: "Internal server error" });
        }
    };
}

export const transferOwnership = handle(service.transferOwnership, "Ownership transferred");
export const getStorage = handle(service.getStorage, "Group storage retrieved");
export const setLimit = handle(service.setLimit, "Storage limit updated");
