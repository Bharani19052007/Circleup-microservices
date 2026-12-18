import AuthLayout from "../components/AuthLayout";
import  "./Register.css";
function Register(){
    return(
        <AuthLayout>
            <div className="register">
                <h2>Register</h2>
                <label>User Name:</label>
                <br></br>
                <input type="text" placeholder="Enter Your Name"></input><br></br>
                <label>Email:</label>
                <br></br>
                <input type="email" placeholder="Enter Your Email"></input><br></br>
                <label>Password:</label>
                <br></br>
                <input type="password" placeholder="Enter Your Password"></input><br></br>
                <label>Confirm Password:</label>
                <br></br>
                <input type="password" placeholder="Confirm Your Password"></input><br></br>
                <button>Register</button>
                <br></br>
                <p>Already have an account? <a href="/login">Login</a></p>
            </div>
        </AuthLayout>
    )
}

export default Register;